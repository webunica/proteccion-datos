-- ============================================
-- Migración 004: Endurecimiento de Seguridad (RLS y RBAC)
-- Sistema Cumplimiento Ley 21.719 Chile
-- ============================================
-- Esta migración refuerza el control de acceso a nivel de base de datos
-- conforme a los principios de seguridad, confidencialidad y responsabilidad
-- proactiva (accountability) de la Ley 21.719 sobre Protección de Datos
-- Personales:
--   1. Previene escalada de privilegios en el registro de usuarios (mínimo
--      privilegio por defecto).
--   2. Aplica separación de privilegios lectura vs. escritura mediante RBAC
--      estricto en PostgreSQL RLS (`client_viewer` solo lectura).
--   3. Garantiza la inmutabilidad de `audit_logs` (solo lectura e inserción)
--      como respaldo probatorio ante la Agencia de Protección de Datos
--      Personales (APDP).
--
-- Migración idempotente: utiliza CREATE OR REPLACE y DROP POLICY IF EXISTS.
-- ============================================


-- ============================================
-- 1. PREVENCIÓN DE ESCALADA DE PRIVILEGIOS EN SIGNUP
-- ============================================
-- Relación Ley 21.719:
--   Deber de adoptar medidas técnicas y organizativas de seguridad y control
--   de acceso (principio de mínimo privilegio). Antes, `handle_new_user()`
--   confiaba en `NEW.raw_user_meta_data->>'role'`, permitiendo que un usuario
--   malicioso se auto-asignara el rol `agency_admin` al registrarse.
--   Ahora todo usuario nuevo recibe obligatoriamente `'client_viewer'`;
--   cualquier elevación de rol debe realizarse explícitamente por un
--   administrador autorizado o mediante service_role.
CREATE OR REPLACE FUNCTION handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.user_profiles (id, role, full_name)
  VALUES (
    NEW.id,
    'client_viewer',
    COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.email)
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;


-- ============================================
-- 2. FUNCIÓN HELPER DE AUTORIZACIÓN DE ESCRITURA POR TENANT
-- ============================================
-- Relación Ley 21.719:
--   Separación de funciones y aislamiento multi-tenant para resguardar la
--   confidencialidad e integridad de los datos personales de cada responsable
--   de tratamiento (tenant).
--   Retorna TRUE únicamente si el usuario autenticado es `agency_admin`, o si
--   pertenece al tenant objetivo con rol `client_operator`.
--   Los usuarios con rol `client_viewer` siempre obtienen FALSE.
CREATE OR REPLACE FUNCTION can_write_tenant(target_tenant_id UUID)
RETURNS BOOLEAN AS $$
  SELECT COALESCE(
    public.is_agency_admin()
    OR (
      target_tenant_id = public.get_user_tenant_id()
      AND public.get_user_role() = 'client_operator'
    ),
    FALSE
  );
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public;


-- ============================================
-- 3. POLÍTICAS RLS GRANULARES (LECTURA VS. ESCRITURA)
-- ============================================
-- Relación Ley 21.719:
--   Reemplaza las políticas genéricas `FOR ALL` por políticas separadas por
--   operación (`SELECT`, `INSERT`, `UPDATE`, `DELETE`), asegurando a nivel de
--   motor de base de datos que:
--     - `client_viewer` solo pueda consultar registros de su propio tenant.
--     - `client_operator` pueda escribir únicamente en su propio tenant
--       (incluyendo validación `WITH CHECK` en `UPDATE` para impedir el
--       traslado de registros a otro tenant).
--     - `agency_admin` mantenga operación completa sobre todos los tenants.


-- --------------------------------------------
-- 3.1 CONSENTS (Registro de consentimientos de cookies)
-- --------------------------------------------
-- Respalda la prueba del consentimiento informado exigida por la Ley 21.719.
DROP POLICY IF EXISTS "tenant_isolation_consents" ON consents;
DROP POLICY IF EXISTS "consents_select_tenant" ON consents;
DROP POLICY IF EXISTS "consents_insert_tenant" ON consents;
DROP POLICY IF EXISTS "consents_update_tenant" ON consents;
DROP POLICY IF EXISTS "consents_delete_tenant" ON consents;

CREATE POLICY "consents_select_tenant" ON consents
  FOR SELECT USING (
    is_agency_admin() OR tenant_id = get_user_tenant_id()
  );

CREATE POLICY "consents_insert_tenant" ON consents
  FOR INSERT WITH CHECK (
    can_write_tenant(tenant_id)
  );

CREATE POLICY "consents_update_tenant" ON consents
  FOR UPDATE
  USING (can_write_tenant(tenant_id))
  WITH CHECK (can_write_tenant(tenant_id));

CREATE POLICY "consents_delete_tenant" ON consents
  FOR DELETE USING (
    can_write_tenant(tenant_id)
  );


-- --------------------------------------------
-- 3.2 RIGHTS_REQUESTS (Solicitudes de derechos ARSOP+)
-- --------------------------------------------
-- Protege la integridad y trazabilidad de los plazos legales de respuesta
-- a titulares de datos (acceso, rectificación, supresión, oposición,
-- portabilidad y bloqueo).
DROP POLICY IF EXISTS "tenant_isolation_rights" ON rights_requests;
DROP POLICY IF EXISTS "rights_requests_select_tenant" ON rights_requests;
DROP POLICY IF EXISTS "rights_requests_insert_tenant" ON rights_requests;
DROP POLICY IF EXISTS "rights_requests_update_tenant" ON rights_requests;
DROP POLICY IF EXISTS "rights_requests_delete_tenant" ON rights_requests;

CREATE POLICY "rights_requests_select_tenant" ON rights_requests
  FOR SELECT USING (
    is_agency_admin() OR tenant_id = get_user_tenant_id()
  );

CREATE POLICY "rights_requests_insert_tenant" ON rights_requests
  FOR INSERT WITH CHECK (
    can_write_tenant(tenant_id)
  );

CREATE POLICY "rights_requests_update_tenant" ON rights_requests
  FOR UPDATE
  USING (can_write_tenant(tenant_id))
  WITH CHECK (can_write_tenant(tenant_id));

CREATE POLICY "rights_requests_delete_tenant" ON rights_requests
  FOR DELETE USING (
    can_write_tenant(tenant_id)
  );


-- --------------------------------------------
-- 3.3 RAT_TREATMENTS (Registro de Actividades de Tratamiento)
-- --------------------------------------------
-- Resguarda el inventario oficial de actividades de tratamiento y bases de
-- licitud ante modificaciones no autorizadas.
DROP POLICY IF EXISTS "tenant_isolation_rat" ON rat_treatments;
DROP POLICY IF EXISTS "rat_treatments_select_tenant" ON rat_treatments;
DROP POLICY IF EXISTS "rat_treatments_insert_tenant" ON rat_treatments;
DROP POLICY IF EXISTS "rat_treatments_update_tenant" ON rat_treatments;
DROP POLICY IF EXISTS "rat_treatments_delete_tenant" ON rat_treatments;

CREATE POLICY "rat_treatments_select_tenant" ON rat_treatments
  FOR SELECT USING (
    is_agency_admin() OR tenant_id = get_user_tenant_id()
  );

CREATE POLICY "rat_treatments_insert_tenant" ON rat_treatments
  FOR INSERT WITH CHECK (
    can_write_tenant(tenant_id)
  );

CREATE POLICY "rat_treatments_update_tenant" ON rat_treatments
  FOR UPDATE
  USING (can_write_tenant(tenant_id))
  WITH CHECK (can_write_tenant(tenant_id));

CREATE POLICY "rat_treatments_delete_tenant" ON rat_treatments
  FOR DELETE USING (
    can_write_tenant(tenant_id)
  );


-- --------------------------------------------
-- 3.4 PRIVACY_POLICIES (Políticas de privacidad)
-- --------------------------------------------
-- Controla la publicación y versionado de políticas de privacidad
-- (se conserva la política pública `public_read_active_policy` para el widget).
DROP POLICY IF EXISTS "tenant_isolation_policies" ON privacy_policies;
DROP POLICY IF EXISTS "privacy_policies_select_tenant" ON privacy_policies;
DROP POLICY IF EXISTS "privacy_policies_insert_tenant" ON privacy_policies;
DROP POLICY IF EXISTS "privacy_policies_update_tenant" ON privacy_policies;
DROP POLICY IF EXISTS "privacy_policies_delete_tenant" ON privacy_policies;

CREATE POLICY "privacy_policies_select_tenant" ON privacy_policies
  FOR SELECT USING (
    is_agency_admin() OR tenant_id = get_user_tenant_id()
  );

CREATE POLICY "privacy_policies_insert_tenant" ON privacy_policies
  FOR INSERT WITH CHECK (
    can_write_tenant(tenant_id)
  );

CREATE POLICY "privacy_policies_update_tenant" ON privacy_policies
  FOR UPDATE
  USING (can_write_tenant(tenant_id))
  WITH CHECK (can_write_tenant(tenant_id));

CREATE POLICY "privacy_policies_delete_tenant" ON privacy_policies
  FOR DELETE USING (
    can_write_tenant(tenant_id)
  );


-- --------------------------------------------
-- 3.5 BREACH_INCIDENTS (Incidentes y brechas de seguridad)
-- --------------------------------------------
-- Resguarda el registro de vulneraciones de seguridad y notificaciones
-- obligatorias a la APDP y a los titulares afectados.
DROP POLICY IF EXISTS "tenant_isolation_breaches" ON breach_incidents;
DROP POLICY IF EXISTS "breach_incidents_select_tenant" ON breach_incidents;
DROP POLICY IF EXISTS "breach_incidents_insert_tenant" ON breach_incidents;
DROP POLICY IF EXISTS "breach_incidents_update_tenant" ON breach_incidents;
DROP POLICY IF EXISTS "breach_incidents_delete_tenant" ON breach_incidents;

CREATE POLICY "breach_incidents_select_tenant" ON breach_incidents
  FOR SELECT USING (
    is_agency_admin() OR tenant_id = get_user_tenant_id()
  );

CREATE POLICY "breach_incidents_insert_tenant" ON breach_incidents
  FOR INSERT WITH CHECK (
    can_write_tenant(tenant_id)
  );

CREATE POLICY "breach_incidents_update_tenant" ON breach_incidents
  FOR UPDATE
  USING (can_write_tenant(tenant_id))
  WITH CHECK (can_write_tenant(tenant_id));

CREATE POLICY "breach_incidents_delete_tenant" ON breach_incidents
  FOR DELETE USING (
    can_write_tenant(tenant_id)
  );


-- --------------------------------------------
-- 3.6 AUDIT_LOGS (Bitácora de auditoría inmutable)
-- --------------------------------------------
-- Relación Ley 21.719:
--   El principio de responsabilidad proactiva y la fiscalización de la APDP
--   exigen trazabilidad íntegra y no repudiable de las acciones realizadas
--   sobre datos personales. Por ello, `audit_logs` es estrictamente
--   append-only bajo RLS: se permiten únicamente `SELECT` e `INSERT`,
--   denegando por defecto cualquier `UPDATE` o `DELETE`.
DROP POLICY IF EXISTS "tenant_isolation_audit" ON audit_logs;
DROP POLICY IF EXISTS "audit_logs_select_tenant" ON audit_logs;
DROP POLICY IF EXISTS "audit_logs_insert_tenant" ON audit_logs;

CREATE POLICY "audit_logs_select_tenant" ON audit_logs
  FOR SELECT USING (
    is_agency_admin() OR tenant_id = get_user_tenant_id()
  );

CREATE POLICY "audit_logs_insert_tenant" ON audit_logs
  FOR INSERT WITH CHECK (
    can_write_tenant(tenant_id)
  );
