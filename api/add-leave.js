// api/add-leave.js
// ─────────────────────────────────────────────────────────────
// Called from Admin → Requests → "+ Add leave for employee".
//
// Records leave on someone's behalf (e.g. sick leave they can't
// submit themselves) as approved, straight onto the calendar.
//
// It goes through the same path as a normal approval so balances
// behave identically: insert as 'pending', then update to 'approved'.
// The update fires the existing triggers — prevent_overuse (refuses if
// there's no allowance or not enough left) and deduct_leave_allowance.
// If the approval is refused, the pending row is removed again.
//
// Days exclude weekends AND public holidays (calculate_leave_days),
// so e.g. Christmas Day isn't counted as a sick day.
//
// Runs server-side with the service role because RLS only lets
// people create requests for themselves.
//
// Security: caller must be signed in with role 'admin' or 'manager'
// (the same people who can approve requests).
//
// Required Vercel env vars (already set):
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY
// ─────────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

// Fallback if calculate_leave_days isn't available: weekdays only.
function weekdaysBetween(start, end) {
  let days = 0
  const d = new Date(`${start}T00:00:00Z`)
  const last = new Date(`${end}T00:00:00Z`)
  while (d <= last) {
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6) days++
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return days
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const SUPABASE_URL = process.env.SUPABASE_URL
  const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!SUPABASE_URL || !SERVICE_KEY) {
    console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY')
    return res.status(500).json({ error: 'Server not configured' })
  }

  const svcHeaders = {
    apikey: SERVICE_KEY,
    Authorization: `Bearer ${SERVICE_KEY}`,
    'Content-Type': 'application/json',
  }
  const rest = (path, init = {}) =>
    fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { ...svcHeaders, ...init.headers } })
  // PostgREST errors come back as { message, details, hint }.
  const errorText = async (r) => {
    const body = await r.json().catch(() => ({}))
    return body.message || body.error || `Request failed (${r.status})`
  }

  // ── 1. Verify the caller is a signed-in admin or manager ────
  const token = (req.headers.authorization || '').replace('Bearer ', '')
  if (!token) return res.status(401).json({ error: 'Not authenticated' })

  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${token}` },
  })
  if (!userRes.ok) return res.status(401).json({ error: 'Invalid session' })
  const caller = await userRes.json()

  const { userId, leaveTypeId, start, end, note } = req.body || {}
  if (!UUID_RE.test(userId || ''))      return res.status(400).json({ error: 'Pick an employee' })
  if (!UUID_RE.test(leaveTypeId || '')) return res.status(400).json({ error: 'Pick a leave type' })
  if (!DATE_RE.test(start || '') || !DATE_RE.test(end || '')) {
    return res.status(400).json({ error: 'Pick a start and end date' })
  }
  if (end < start) return res.status(400).json({ error: "End date can't be before the start date" })
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : ''

  try {
    const [callerRes, targetRes, typeRes] = await Promise.all([
      rest(`users?id=eq.${caller.id}&select=full_name,role,deleted_at`),
      rest(`users?id=eq.${userId}&select=id,full_name,deleted_at`),
      rest(`leave_types?id=eq.${leaveTypeId}&select=id,name`),
    ])
    if (!callerRes.ok || !targetRes.ok || !typeRes.ok) throw new Error('Could not load details')
    const [callerProfile] = await callerRes.json()
    const [target] = await targetRes.json()
    const [leaveType] = await typeRes.json()

    if (!['admin', 'manager'].includes(callerProfile?.role) || callerProfile?.deleted_at) {
      return res.status(403).json({ error: 'Only admins and managers can add leave for employees' })
    }
    if (!target || target.deleted_at) return res.status(404).json({ error: 'Employee not found' })
    if (!leaveType) return res.status(404).json({ error: 'Leave type not found' })

    // ── 2. Don't double-book ──────────────────────────────────
    const overlapRes = await rest(
      `leave_requests?user_id=eq.${userId}` +
      `&status=in.(pending,approved,cancellation_pending)` +
      `&start_date=lte.${end}&end_date=gte.${start}` +
      `&select=start_date,end_date,status,leave_types(name)`
    )
    if (!overlapRes.ok) throw new Error(await errorText(overlapRes))
    const overlaps = await overlapRes.json()
    if (overlaps.length) {
      const o = overlaps[0]
      return res.status(409).json({
        error: `${target.full_name} already has ${o.leave_types?.name ?? 'leave'} (${o.status}) ` +
               `from ${o.start_date} to ${o.end_date}. Cancel or change that first.`,
      })
    }

    // ── 3. Working days, excluding public holidays ────────────
    let days = null
    const daysRes = await rest('rpc/calculate_leave_days', {
      method: 'POST',
      body: JSON.stringify({ p_start: start, p_end: end }),
    })
    if (daysRes.ok) days = Number(await daysRes.json())
    if (days == null || Number.isNaN(days)) days = weekdaysBetween(start, end)
    if (days <= 0) {
      return res.status(400).json({ error: 'There are no working days in that date range' })
    }

    // ── 4. Insert as pending, then approve (fires the balance triggers) ─
    const recordedBy = `Recorded by ${callerProfile.full_name ?? caller.email}`
    const insertRes = await rest('leave_requests', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        user_id: userId,
        leave_type_id: leaveTypeId,
        start_date: start,
        end_date: end,
        days_requested: days,
        hours_requested: null,
        reason: cleanNote || null,
        status: 'pending',
        conflict_flag: false,
        conflict_detail: null,
      }),
    })
    if (!insertRes.ok) throw new Error(await errorText(insertRes))
    const [created] = await insertRes.json()

    const approveRes = await rest(`leave_requests?id=eq.${created.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'approved', approver_id: caller.id, admin_note: recordedBy }),
    })
    if (!approveRes.ok) {
      // e.g. "No leave allowance found…" / "Insufficient leave allowance…"
      const reason = await errorText(approveRes)
      await rest(`leave_requests?id=eq.${created.id}`, { method: 'DELETE' })
      return res.status(400).json({ error: reason })
    }

    // ── 5. Audit trail (same shape as a normal approval) ──────
    const auditRes = await rest('leave_audit_log', {
      method: 'POST',
      body: JSON.stringify({
        leave_request_id: created.id,
        action: 'approve',
        performed_by: caller.id,
        performed_by_name: callerProfile.full_name ?? caller.email ?? 'Unknown',
        note: `${recordedBy} on behalf of ${target.full_name}${cleanNote ? ` — ${cleanNote}` : ''}`,
      }),
    })
    if (!auditRes.ok) console.warn('Audit log insert failed:', auditRes.status, await errorText(auditRes))

    return res.status(200).json({
      data: { id: created.id, days, name: target.full_name, type: leaveType.name },
    })
  } catch (err) {
    console.error('Add leave failed:', err)
    return res.status(500).json({ error: err.message || 'Failed to add leave' })
  }
}
