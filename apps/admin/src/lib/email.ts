export interface SendEmailParams {
  to: string | string[];
  subject: string;
  html: string;
  from?: string;
}

export interface SendEmailResult {
  sent: boolean;
  detail: string;
  simulated?: boolean;
}

interface EmailProvider {
  send(params: {
    to: string[];
    subject: string;
    html: string;
    from: string;
  }): Promise<SendEmailResult>;
}

const DEFAULT_FROM = 'proteccion-datos@webunica.cl';

/**
 * Proveedor Resend (HTTP API).
 * Para migrar a Amazon SES en el futuro, basta implementar otro EmailProvider
 * (p. ej. sesProvider con @aws-sdk/client-sesv2) y seleccionarlo en getEmailProvider().
 */
const resendProvider: EmailProvider = {
  async send({ to, subject, html, from }) {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      return {
        sent: true,
        simulated: true,
        detail: 'Simulado (RESEND_API_KEY no configurada)',
      };
    }

    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to,
          subject,
          html,
        }),
      });

      if (response.ok) {
        return {
          sent: true,
          detail: 'Enviado exitosamente vía Resend',
        };
      }

      const errData = await response.json().catch(() => null);
      return {
        sent: false,
        detail: `Error en Resend (${response.status}): ${errData?.message || 'Error desconocido'}`,
      };
    } catch (err: any) {
      return {
        sent: false,
        detail: `Falla en transporte de correo: ${err?.message || String(err)}`,
      };
    }
  },
};

function getEmailProvider(): EmailProvider {
  return resendProvider;
}

export async function sendEmail({
  to,
  subject,
  html,
  from,
}: SendEmailParams): Promise<SendEmailResult> {
  const recipients = (Array.isArray(to) ? to : [to])
    .map((addr) => addr.trim())
    .filter(Boolean);

  if (recipients.length === 0) {
    return {
      sent: false,
      detail: 'No se especificaron destinatarios válidos',
    };
  }

  const sender = from || process.env.EMAIL_FROM || DEFAULT_FROM;
  const provider = getEmailProvider();

  return provider.send({
    to: recipients,
    subject,
    html,
    from: sender,
  });
}
