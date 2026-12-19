/**
 * @sist-protec-datos/widget — Entry point
 *
 * Bootstraps the Ley 21.719 compliance widget from a single <script> tag:
 *
 *   <script
 *     src="https://privacy.domain.com/widget.js"
 *     data-tenant="mi-tienda-cl"
 *     data-api="https://privacy.domain.com"
 *     data-color="#2563eb"
 *     data-privacy-url="/politica-de-privacidad"
 *     data-name="Mi Tienda"
 *   ></script>
 *
 * Alternatively, the widget reads `window.LEY21719_CONFIG` (set via
 * the WordPress plugin's inline script) when data attributes are absent.
 *
 * Exposes a public API at `window.LEY21719` for programmatic control.
 */

import {
  getConsentState,
  saveConsentState,
  hasValidConsent,
  sendConsentToAPI,
  dispatchConsentEvent,
  initGoogleConsentMode,
} from './consent';
import { createBanner, type BannerConfig } from './banner';
import { initRightsForm } from './rights-form';

interface RemoteTenantConfig {
  name?: string;
  primaryColor?: string;
  textColor?: string;
  backgroundColor?: string;
  position?: 'bottom' | 'top';
  bannerPosition?: 'bottom' | 'top';
  language?: 'es' | 'en';
  policy_version?: string;
  privacy_url?: string;
}

(function () {
  // -------------------------------------------------------------------------
  // 1. Resolve configuration
  // -------------------------------------------------------------------------

  // Support reading from window.LEY21719_CONFIG (WordPress plugin approach)
  const winConfig: Record<string, string> =
    (window as any).LEY21719_CONFIG || {};

  // Locate the most recently evaluated <script data-tenant="…"> tag.
  // `document.currentScript` is null when the script is deferred/async, so
  // we fall back to querySelectorAll and pick the last match.
  let scriptEl: HTMLScriptElement | null =
    document.currentScript as HTMLScriptElement | null;
  if (!scriptEl || !scriptEl.getAttribute('data-tenant')) {
    const all = document.querySelectorAll<HTMLScriptElement>(
      'script[data-tenant]',
    );
    scriptEl = all.length ? all[all.length - 1] : null;
  }

  function attr(name: string): string {
    return (
      scriptEl?.getAttribute(name) ||
      winConfig[name.replace('data-', '')] ||
      ''
    );
  }

  const tenantSlug = attr('data-tenant');

  let scriptSrcOrigin = '';
  if (scriptEl && scriptEl.src) {
    try {
      const u = new URL(scriptEl.src);
      scriptSrcOrigin = u.origin;
    } catch {}
  }

  const apiBaseUrl = (
    attr('data-api') ||
    scriptSrcOrigin ||
    'https://proteccion-datos-admin.vercel.app'
  ).replace(/\/$/, '');
  const explicitColor = attr('data-color');
  const explicitTextColor = attr('data-text-color');
  const explicitBackgroundColor = attr('data-bg-color');
  const explicitPosition = attr('data-position');
  const explicitPrivacyUrl = attr('data-privacy-url');
  const explicitName = attr('data-name');

  const primaryColor = explicitColor || '#2563eb';
  const privacyUrl = explicitPrivacyUrl || '#politica-privacidad';
  const tenantName = explicitName || 'esta tienda';

  if (!tenantSlug) {
    console.warn(
      '[Ley21719] Missing data-tenant attribute — widget not initialised.',
    );
    return;
  }

  // -------------------------------------------------------------------------
  // 2. Banner configuration object & policy version
  // -------------------------------------------------------------------------

  let policyVersion = '1.0';

  const bannerConfig: BannerConfig = {
    primaryColor,
    textColor: explicitTextColor || '#111827',
    backgroundColor: explicitBackgroundColor || '#ffffff',
    position: explicitPosition === 'top' ? 'top' : 'bottom',
    language: 'es',
    privacyPolicyUrl: privacyUrl,
    tenantName,
  };

  /**
   * Fetches dynamic tenant configuration from the backend with a short timeout
   * (~2000ms). Explicit `data-*` attributes take precedence over remote values.
   * Failures or timeouts are silently ignored so the widget never blocks.
   */
  async function loadRemoteConfig(): Promise<void> {
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller
      ? window.setTimeout(() => controller.abort(), 2000)
      : undefined;

    try {
      const res = await fetch(
        `${apiBaseUrl}/api/config/${encodeURIComponent(tenantSlug)}`,
        {
          method: 'GET',
          signal: controller?.signal,
        },
      );
      if (!res.ok) return;

      const remote = (await res.json()) as RemoteTenantConfig;
      if (!remote || typeof remote !== 'object') return;

      if (!explicitColor && remote.primaryColor) {
        bannerConfig.primaryColor = remote.primaryColor;
      }
      if (!explicitTextColor && remote.textColor) {
        bannerConfig.textColor = remote.textColor;
      }
      if (!explicitBackgroundColor && remote.backgroundColor) {
        bannerConfig.backgroundColor = remote.backgroundColor;
      }
      const remotePosition = remote.position || remote.bannerPosition;
      if (
        !explicitPosition &&
        (remotePosition === 'top' || remotePosition === 'bottom')
      ) {
        bannerConfig.position = remotePosition;
      }
      if (!explicitPrivacyUrl && remote.privacy_url) {
        bannerConfig.privacyPolicyUrl = remote.privacy_url;
      }
      if (!explicitName && remote.name) {
        bannerConfig.tenantName = remote.name;
      }
      if (remote.language === 'es' || remote.language === 'en') {
        bannerConfig.language = remote.language;
      }
      if (
        typeof remote.policy_version === 'string' &&
        remote.policy_version.trim()
      ) {
        policyVersion = remote.policy_version.trim();
      }
    } catch {
      // Network error or timeout — proceed using data-* attributes / defaults
    } finally {
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. Consent handler
  // -------------------------------------------------------------------------

  function handleConsentAccepted(categories: {
    essential: boolean;
    analytics: boolean;
    marketing: boolean;
    personalization: boolean;
  }): void {
    const state = {
      given: true,
      version: policyVersion,
      timestamp: Date.now(),
      categories,
    };

    saveConsentState(state);
    dispatchConsentEvent(state);
    // Fire-and-forget — never block the page on a network call
    sendConsentToAPI(tenantSlug, apiBaseUrl, state).catch(() => {});
  }

  // -------------------------------------------------------------------------
  // 4. Banner initialisation
  // -------------------------------------------------------------------------

  function initBanner(): void {
    if (!hasValidConsent(policyVersion)) {
      createBanner(bannerConfig, handleConsentAccepted);
    } else {
      // Re-dispatch stored consent so GTM / listeners get the state on load
      const state = getConsentState();
      if (state) dispatchConsentEvent(state);

      // Show the floating "Gestionar cookies" button so users can revisit
      ensureFloatingButton();
    }
  }

  /** Creates the floating manage-cookies button if it doesn't exist yet. */
  function ensureFloatingButton(): void {
    if (document.getElementById('ley21719-floating-btn')) return;

    const btn = document.createElement('button');
    btn.id = 'ley21719-floating-btn';
    btn.setAttribute('aria-label', 'Gestionar preferencias de cookies');
    btn.innerHTML = '🍪 Gestionar cookies';
    btn.style.cssText = [
      'position:fixed',
      'bottom:16px',
      'left:16px',
      'z-index:999998',
      `background:${bannerConfig.primaryColor}`,
      'color:#fff',
      'border:none',
      'border-radius:20px',
      'padding:6px 14px',
      'font-size:11px',
      'font-weight:500',
      'cursor:pointer',
      'box-shadow:0 2px 8px rgba(0,0,0,0.15)',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
      'display:flex',
      'align-items:center',
      'gap:6px',
      'line-height:1.5',
    ].join(';');

    btn.addEventListener('click', () => {
      createBanner(bannerConfig, handleConsentAccepted);
      btn.style.display = 'none';
    });

    document.body.appendChild(btn);
  }

  // -------------------------------------------------------------------------
  // 5. Rights form initialisation
  // -------------------------------------------------------------------------

  function initRightsForms(): void {
    // Support both id="ley21719-rights-form" and data-ley21719-rights="true"
    const containers = document.querySelectorAll<HTMLElement>(
      '#ley21719-rights-form, [data-ley21719-rights]',
    );
    containers.forEach((container) => {
      initRightsForm(tenantSlug, apiBaseUrl, container);
    });
  }

  // -------------------------------------------------------------------------
  // 6. Bootstrap: wait for DOM if needed
  // -------------------------------------------------------------------------

  async function boot(): Promise<void> {
    initGoogleConsentMode();
    await loadRemoteConfig();
    initBanner();
    initRightsForms();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // -------------------------------------------------------------------------
  // 7. Event listeners
  // -------------------------------------------------------------------------

  // Internal event dispatched by the floating button inside banner.ts
  window.addEventListener('ley21719:show_banner', () => {
    createBanner(bannerConfig, handleConsentAccepted);
  });

  // -------------------------------------------------------------------------
  // 8. Public JavaScript API  (window.LEY21719)
  // -------------------------------------------------------------------------

  (window as any).LEY21719 = {
    /**
     * Programmatically open the consent banner.
     * Useful for custom "Cookie settings" links.
     */
    showBanner(): void {
      createBanner(bannerConfig, handleConsentAccepted);
    },

    /**
     * Returns the current `ConsentState` or `null` if no consent has been
     * recorded yet.
     */
    getConsent: getConsentState,

    /**
     * Withdraws consent: clears cookie + localStorage and re-opens the
     * banner so the user can make a fresh selection.
     */
    withdraw(): void {
      document.cookie =
        'ley21719_consent=; max-age=0; path=/; SameSite=Lax';
      try {
        localStorage.removeItem('ley21719_consent');
      } catch {
        // ignore
      }
      createBanner(bannerConfig, handleConsentAccepted);
    },
  };
})();
