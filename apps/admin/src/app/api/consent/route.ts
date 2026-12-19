import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import type { ConsentPostBody } from '@/types/shared';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

function getAdminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co';
  const supabaseServiceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    'placeholder-service-key';

  return createClient(supabaseUrl, supabaseServiceKey);
}

export async function POST(request: NextRequest) {
  try {
    const ip = getClientIp(request);
    const rateLimit = checkRateLimit(`consent:${ip}`, {
      maxRequests: 30,
      windowMs: 60 * 1000,
    });

    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Demasiados registros de consentimiento. Intenta nuevamente en unos segundos.' },
        {
          status: 429,
          headers: {
            ...corsHeaders(),
            'Retry-After': String(rateLimit.retryAfterSeconds),
          },
        }
      );
    }

    const supabase = getAdminClient();
    const body: ConsentPostBody = await request.json();
    const { tenant_slug, session_id, categories, policy_version } = body;

    if (!tenant_slug || !session_id || !categories || !policy_version) {
      return NextResponse.json(
        { error: 'Campos requeridos incompletos' },
        { status: 400, headers: corsHeaders() }
      );
    }

    // Validar existencia de tenant
    const { data: tenant, error: tenantError } = await supabase
      .from('tenants')
      .select('id')
      .eq('slug', tenant_slug)
      .eq('is_active', true)
      .single();

    if (tenantError || !tenant) {
      return NextResponse.json(
        { error: 'Tienda/Tenant no encontrado o inactivo' },
        { status: 404, headers: corsHeaders() }
      );
    }

    // Anonimización criptográfica de la dirección IP
    const ipHash = hashIP(ip);

    // Generación de Prueba Criptográfica HMAC-SHA256 con Marca de Tiempo (Art. 21 y Carga de la Prueba Ley 21.719)
    const hmacSecret = getIpHashSalt('dev-only-ley21719-consent-hmac-secret');
    const timestamp = Date.now();
    const canonicalPayload = `${tenant.id}:${session_id}:${timestamp}:${JSON.stringify({
      essential: !!categories.essential,
      analytics: !!categories.analytics,
      marketing: !!categories.marketing,
      personalization: !!categories.personalization,
    })}:${policy_version}`;

    const proofToken = crypto
      .createHmac('sha256', hmacSecret)
      .update(canonicalPayload)
      .digest('hex');

    const enhancedCategories = {
      ...categories,
      _proof: {
        hmac: proofToken,
        timestamp,
        algorithm: 'HMAC-SHA256',
        canonical_payload: canonicalPayload,
      },
    };

    const { error: insertError } = await supabase.from('consents').insert({
      tenant_id: tenant.id,
      session_id,
      ip_hash: ipHash,
      categories: enhancedCategories,
      policy_version,
      user_agent: request.headers.get('user-agent'),
    });

    if (insertError) {
      console.error('Error insertando consentimiento:', insertError);
      return NextResponse.json(
        { error: 'Error al registrar consentimiento' },
        { status: 500, headers: corsHeaders() }
      );
    }

    return NextResponse.json(
      {
        success: true,
        proof_token: proofToken,
        timestamp,
        algorithm: 'HMAC-SHA256',
      },
      { status: 201, headers: corsHeaders() }
    );
  } catch (err) {
    console.error('Consent API Error:', err);
    return NextResponse.json(
      { error: 'Error interno del servidor' },
      { status: 500, headers: corsHeaders() }
    );
  }
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders(),
  });
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

function getIpHashSalt(devFallback: string): string {
  const secret = process.env.IP_HASH_SALT;
  if (secret && secret.trim().length > 0) {
    return secret;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('IP_HASH_SALT es obligatorio en entorno de producción');
  }
  console.warn('[SECURITY] IP_HASH_SALT no está definido; usando fallback local solo para desarrollo.');
  return devFallback;
}

function hashIP(ip: string): string {
  const salt = getIpHashSalt('dev-only-ley21719-ip-salt');
  return crypto.createHash('sha256').update(ip + salt).digest('hex');
}
