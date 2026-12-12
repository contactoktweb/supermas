/**
 * POST /api/users/:id/password — Restablece la contraseña de un usuario (solo administradores).
 *
 * El administrador escribe una contraseña nueva (que cumpla la política) o deja que el servidor
 * genere una temporal. En ambos casos el usuario debe cambiarla al ingresar (misma bandera que al
 * crearlo). La contraseña temporal se devuelve una sola vez y nunca se guarda ni se registra.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { requireServerUser, AuthError } from '@/lib/auth/server-auth'
import { PROTECTED_ROLE } from '@/features/users/services/role-assignment'
import { MUST_CHANGE_PASSWORD_KEY } from '@/lib/auth/password-change-flag'
import { generateTemporaryPassword } from '@/lib/auth/temporary-password'
import { newPasswordSchema } from '@/features/auth/schemas/password-policy.schema'

const NO_STORE = { 'Cache-Control': 'no-store' }
const jsonError = (error: string, status: number) =>
  NextResponse.json({ success: false, error }, { status, headers: NO_STORE })

const bodySchema = z.object({ password: newPasswordSchema.optional() })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const caller = await requireServerUser(request)
    if (!caller.isAdmin) return jsonError('Solo un administrador puede restablecer contraseñas.', 403)

    const { id } = await params
    if (!UUID.test(id)) return jsonError('Usuario inválido.', 400)
    if (id === caller.userId) {
      return jsonError('Para cambiar su propia contraseña use la opción "Cambiar contraseña" de su perfil.', 400)
    }

    const parsed = bodySchema.safeParse(await request.json().catch(() => ({})))
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || 'La contraseña no cumple la política de seguridad.', 400)
    }

    // El usuario debe ser de la misma empresa; las cuentas SUPERADMIN solo las toca otro SUPERADMIN.
    const { data: target, error: targetErr } = await supabaseAdmin
      .from('users')
      .select('id, full_name, company_id, roles ( code )')
      .eq('id', id)
      .maybeSingle()
    if (targetErr || !target || target.company_id !== caller.companyId) {
      return jsonError('Usuario no encontrado en su empresa.', 404)
    }
    const targetRole = (target as any).roles?.code as string | undefined
    if (targetRole === PROTECTED_ROLE && caller.roleCode !== PROTECTED_ROLE) {
      return jsonError('La contraseña de un SUPERADMIN solo la restablece otro superadministrador.', 403)
    }

    const { data: authUser, error: authGetErr } = await supabaseAdmin.auth.admin.getUserById(id)
    if (authGetErr || !authUser?.user) return jsonError('No se encontró la cuenta de acceso del usuario.', 404)

    const temporaryPassword = parsed.data.password ? undefined : generateTemporaryPassword()
    const newPassword = parsed.data.password ?? (temporaryPassword as string)

    const { error: updErr } = await supabaseAdmin.auth.admin.updateUserById(id, {
      password: newPassword,
      app_metadata: { ...(authUser.user.app_metadata || {}), [MUST_CHANGE_PASSWORD_KEY]: true },
    })
    if (updErr) {
      console.error('Error al restablecer la contraseña:', updErr.message)
      return jsonError('No se pudo restablecer la contraseña.', 400)
    }

    await supabaseAdmin.from('audit_logs').insert({
      company_id: caller.companyId,
      user_id: caller.userId,
      user_name: caller.fullName || caller.email,
      action: 'USER_PASSWORD_RESET',
      module: 'USERS',
      entity_name: 'users',
      entity_id: id,
      new_value: { target: target.full_name, generated: Boolean(temporaryPassword), must_change_password: true },
    })

    return NextResponse.json(
      { success: true, ...(temporaryPassword ? { temporaryPassword } : {}) },
      { headers: NO_STORE }
    )
  } catch (e) {
    if (e instanceof AuthError) return jsonError(e.message, e.status)
    console.error('Error no controlado al restablecer contraseña:', e instanceof Error ? e.message : e)
    return jsonError('Error interno al restablecer la contraseña.', 500)
  }
}
