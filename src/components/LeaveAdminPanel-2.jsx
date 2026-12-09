/**
 * src/components/LeaveAdminPanel.jsx
 * ─────────────────────────────────────────────────────────────
 * Leave Management — Admin Panel
 * Wired up to Supabase against the migration_01 + migration_02
 * + migration_03 + migration_04 schema.
 *
 * VIEWS USED:
 *   - v_leave_balances   → Allowances tab
 *   - v_pending_requests → (future: approval panel)
 *
 * FUNCTIONS USED:
 *   - seed_annual_allowances(year, admin_uuid)
 *   - adjust_allowance(user_id, leave_type_id, year, new_total, performed_by, note)
 *   - sync_leave_type_allowances(leave_type_id, from_year, old_days, performed_by, apply)
 *   - add_allowance_extra / remove_allowance_extra / set_allowance_base
 *
 * A leave type's days (leave_types.max_days_per_year) are the single
 * source of truth. The company-wide entitlement row is a copy kept in
 * step by a trigger (migration_16).
 *
 * A person's allowance total is base + extras (migration_17). Extra
 * days live in leave_allowance_extras with a reason; total_days is
 * worked out by the database, never typed in.
 * ─────────────────────────────────────────────────────────────
 */

import React, { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import { sendEmail, emailShell, EMAIL_BADGES } from '../lib/notify'

// ─── Colour swatch ────────────────────────────────────────────
const Swatch = ({ color }) => (
  <span
    style={{
      display: 'inline-block',
      width: 10,
      height: 10,
      borderRadius: 3,
      background: color,
      marginRight: 6,
      flexShrink: 0,
    }}
  />
)

// ─── Progress bar ─────────────────────────────────────────────
const ProgressBar = ({ used, total }) => {
  const pct = total > 0 ? Math.round((used / total) * 100) : 0
  const fill = pct > 80 ? '#E24B4A' : pct > 50 ? '#EF9F27' : '#1D9E75'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={{ fontSize: 13 }}>{used} days</span>
      <div style={{ width: 80, height: 5, background: '#e5e7eb', borderRadius: 3, overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: fill, borderRadius: 3 }} />
      </div>
    </div>
  )
}

// ─── Toggle switch ────────────────────────────────────────────
const Toggle = ({ checked, onChange }) => (
  <label style={{ position: 'relative', display: 'inline-block', width: 32, height: 18, cursor: 'pointer' }}>
    <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)}
      style={{ opacity: 0, width: 0, height: 0 }} />
    <span style={{
      position: 'absolute', inset: 0,
      background: checked ? '#1D9E75' : '#d1d5db',
      borderRadius: 9, transition: '.2s',
    }}>
      <span style={{
        position: 'absolute', width: 12, height: 12,
        left: checked ? 17 : 3, top: 3,
        background: '#fff', borderRadius: '50%', transition: '.2s',
      }} />
    </span>
  </label>
)

// ─── Badge ────────────────────────────────────────────────────
const Badge = ({ children, variant = 'gray' }) => {
  const styles = {
    green:  { background: '#E1F5EE', color: '#0F6E56' },
    amber:  { background: '#FAEEDA', color: '#854F0B' },
    gray:   { background: '#F1EFE8', color: '#5F5E5A' },
    blue:   { background: '#E6F1FB', color: '#185FA5' },
    red:    { background: '#FCEBEB', color: '#A32D2D' },
  }
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center',
      padding: '2px 8px', borderRadius: 20,
      fontSize: 11, fontWeight: 500,
      ...styles[variant],
    }}>{children}</span>
  )
}

// ─── Modal wrapper ────────────────────────────────────────────
const Modal = ({ open, onClose, title, children }) => {
  if (!open) return null
  return (
    <div onClick={onClose} style={{
      position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50,
      borderRadius: 12,
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        background: '#fff', borderRadius: 12, border: '0.5px solid #e5e7eb',
        padding: '1.5rem', width: 400, maxWidth: '90%',
        boxShadow: '0 8px 32px rgba(0,0,0,0.12)',
      }}>
        <h3 style={{ fontSize: 15, fontWeight: 500, marginBottom: '1rem' }}>{title}</h3>
        {children}
      </div>
    </div>
  )
}

// ─── Field ────────────────────────────────────────────────────
const Field = ({ label, children }) => (
  <div style={{ marginBottom: '0.85rem' }}>
    <label style={{ display: 'block', fontSize: 12, color: '#6b7280', marginBottom: 4 }}>{label}</label>
    {children}
  </div>
)

const inputStyle = {
  width: '100%', fontSize: 13, padding: '0.45rem 0.65rem',
  border: '0.5px solid #d1d5db', borderRadius: 8,
  fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box',
}

const selectStyle = { ...inputStyle }

// ─── Button ───────────────────────────────────────────────────
const Btn = ({ children, onClick, variant = 'default', size = 'md', disabled }) => {
  const base = {
    display: 'inline-flex', alignItems: 'center', gap: 6,
    fontSize: size === 'sm' ? 12 : 13,
    padding: size === 'sm' ? '0.3rem 0.65rem' : '0.45rem 0.9rem',
    borderRadius: 8, cursor: disabled ? 'not-allowed' : 'pointer',
    fontFamily: 'inherit', transition: 'all .15s', border: '0.5px solid #d1d5db',
    opacity: disabled ? 0.5 : 1,
  }
  const variants = {
    default:  { background: 'transparent', color: '#111' },
    primary:  { background: '#1D9E75', border: '0.5px solid #1D9E75', color: '#fff' },
    danger:   { background: 'transparent', border: '0.5px solid #fca5a5', color: '#991b1b' },
  }
  return (
    <button onClick={disabled ? undefined : onClick} style={{ ...base, ...variants[variant] }}>
      {children}
    </button>
  )
}

// ─── Table shell ──────────────────────────────────────────────
const Table = ({ headers, children, empty }) => (
  <div style={{ border: '0.5px solid #e5e7eb', borderRadius: 12, overflow: 'hidden' }}>
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
      <thead>
        <tr>
          {headers.map(h => (
            <th key={h} style={{
              textAlign: 'left', padding: '0.6rem 0.75rem',
              fontSize: 11, fontWeight: 500, color: '#6b7280',
              borderBottom: '0.5px solid #e5e7eb',
              textTransform: 'uppercase', letterSpacing: '0.06em',
              background: '#fafafa',
            }}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {children}
        {!children || (Array.isArray(children) && children.filter(Boolean).length === 0) ? (
          <tr><td colSpan={headers.length} style={{ textAlign: 'center', padding: '2rem', color: '#9ca3af', fontSize: 13 }}>{empty}</td></tr>
        ) : null}
      </tbody>
    </table>
  </div>
)

const TR = ({ children }) => (
  <tr style={{ borderBottom: '0.5px solid #f3f4f6' }}
    onMouseEnter={e => e.currentTarget.style.background = '#fafafa'}
    onMouseLeave={e => e.currentTarget.style.background = ''}>
    {children}
  </tr>
)

const TD = ({ children, style }) => (
  <td style={{ padding: '0.7rem 0.75rem', verticalAlign: 'middle', ...style }}>{children}</td>
)

// ═══════════════════════════════════════════════════════════════
// MAIN COMPONENT
// ═══════════════════════════════════════════════════════════════

export default function LeaveAdminPanel() {
  const currentYear = new Date().getFullYear()

  const [tab, setTab] = useState('overview')

  const [leaveTypes, setLeaveTypes] = useState([])
  const [ltLoading, setLtLoading] = useState(false)
  const [ltModal, setLtModal] = useState(false)
  const [ltEditing, setLtEditing] = useState(null)
  const [ltForm, setLtForm] = useState({ name: '', days: '', color: '#4CAF50', approval: true, rollover: false })

  const [entitlements, setEntitlements] = useState([])
  const [entModal, setEntModal] = useState(false)
  const [entForm, setEntForm] = useState({ typeId: '', role: 'employee', days: '' })
  const [syncPrompt, setSyncPrompt] = useState(null) // { typeId, typeName, oldDays, newDays, rows } after a leave type's days change
  const [syncBusy, setSyncBusy] = useState(false)

  const [allowances, setAllowances] = useState([])
  const [alYear, setAlYear] = useState(currentYear) // updated to holidayYearLabel after load
  const [alSearch, setAlSearch] = useState('') // employee search (name/email)
  const [alModal, setAlModal] = useState(false)
  const [alForm, setAlForm] = useState({ userId: '', typeId: '', year: currentYear, total: '' })
  const [extras, setExtras] = useState([]) // leave_allowance_extras, all users
  const [adjustTarget, setAdjustTarget] = useState(null) // allowance row being adjusted
  const [baseForm, setBaseForm] = useState('')
  const [extraForm, setExtraForm] = useState({ days: '', reason: '', recurring: false })
  const [adjustBusy, setAdjustBusy] = useState(false)
  const [rolloverModal, setRolloverModal] = useState(null) // admin: view an employee's rollover detail
  const [employees, setEmployees] = useState([])

  // Admin → Requests → "+ Add leave for employee" (e.g. sick leave)
  const emptyAddLeave = { userId: '', typeId: '', start: '', end: '', note: '' }
  const [addLeaveModal, setAddLeaveModal] = useState(false)
  const [addLeaveForm,  setAddLeaveForm]  = useState(emptyAddLeave)
  const [addLeaveDays,  setAddLeaveDays]  = useState(null) // working-day preview
  const [addLeaveBusy,  setAddLeaveBusy]  = useState(false)

  const [requests, setRequests] = useState([])
  const [reqFilter, setReqFilter] = useState('pending')
  const [actionModal, setActionModal] = useState(null)
  const [actionNote, setActionNote] = useState('')

  const [auditLog,     setAuditLog]     = useState([])
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditPage,    setAuditPage]    = useState(1)
  const [auditTotal,   setAuditTotal]   = useState(0)
  const [auditFilter,  setAuditFilter]  = useState('all')
  const [auditSearch,  setAuditSearch]  = useState('') // employee search (name/email)
  const AUDIT_PAGE_SIZE = 50

  const [empList, setEmpList] = useState([]) // includes deleted users (audit log needs their names)
  const activeEmps = empList.filter(e => !e.deleted_at)
  const [myId, setMyId] = useState(null)
  const isAdmin = empList.find(e => e.id === myId)?.role === 'admin' // managers can't delete users
  const [deleteTarget, setDeleteTarget] = useState(null) // employee row awaiting confirmation
  const [deleteBusy,   setDeleteBusy]   = useState(false)
  const [empModal, setEmpModal] = useState(false)
  const [empEditing, setEmpEditing] = useState(null)
  const [empForm, setEmpForm] = useState({ full_name: '', email: '', role: 'employee', company: '', department: '', manager_id: '' })

  // Add user / invite state
  const [addUserModal,   setAddUserModal]   = useState(false)
  const [addUserBusy,    setAddUserBusy]    = useState(false)
  const [addUserForm,    setAddUserForm]    = useState({ full_name:'', email:'', role:'employee', department:'', company:'', manager_id:'' })
  const [inviteLink,     setInviteLink]     = useState(null) // shown after invite created
  const [pendingInvites, setPendingInvites] = useState([])
  const [invitesLoading, setInvitesLoading] = useState(false)

  const [seedLoading, setSeedLoading] = useState(false)
  const [seedYear,    setSeedYear]    = useState(currentYear + 1) // default to next year so admin seeds ahead
  const [toast, setToast] = useState(null)

  // Holiday year state — from get_holiday_year_dates()
  const [holidayYearLabel, setHolidayYearLabel] = useState(currentYear)
  const [holidayYearStartDate, setHolidayYearStartDate] = useState(null)
  const [holidayYearEndDate,   setHolidayYearEndDate]   = useState(null)

  // Holiday year setting — MM-DD string from company_settings
  const [holidayYearStart, setHolidayYearStart] = useState('01-01')
  const [holidayYearSaving, setHolidayYearSaving] = useState(false)

  const loadHolidayYear = useCallback(async () => {
    try {
      const { data } = await supabase.rpc('get_holiday_year_dates')
      if (data?.[0]) {
        setHolidayYearLabel(data[0].year_label)
        setHolidayYearStartDate(data[0].year_start)
        setHolidayYearEndDate(data[0].year_end)
        setSeedYear(data[0].year_label + 1)
        // Only set alYear once on initial load if it's still the default
        setAlYear(prev => prev === new Date().getFullYear() ? data[0].year_label : prev)
      }
    } catch { /* silently ignore */ }
  }, [])

  // Rollover settings
  const [rolloverEnabled,      setRolloverEnabled]      = useState(true)
  const [rolloverMaxDays,      setRolloverMaxDays]       = useState('5')
  const [rolloverExpiryMonths, setRolloverExpiryMonths] = useState('3')
  const [rolloverSaving,       setRolloverSaving]        = useState(false)
  const [rolloverPreview,      setRolloverPreview]       = useState(null)
  const [rolloverRunning,      setRolloverRunning]       = useState(false)

  // Public holidays
  const [publicHolidays,    setPublicHolidays]    = useState([])
  const [phLoading,         setPhLoading]          = useState(false)
  const [phYear,            setPhYear]             = useState(new Date().getFullYear())
  const [phRegion,          setPhRegion]           = useState('england-and-wales')
  const [phImporting,       setPhImporting]        = useState(false)
  const [phApiHolidays,     setPhApiHolidays]      = useState([]) // fetched from gov.uk, not yet saved

  const showToast = (msg, type = 'success') => {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 3000)
  }

  const loadRequests = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('leave_requests')
        .select(`
          id, start_date, end_date, days_requested, hours_requested,
          status, reason, admin_note, conflict_flag, conflict_detail, created_at,
          leave_types ( name, color ),
          user:users!leave_requests_user_id_fkey ( full_name, role, email )
        `)
        .order('created_at', { ascending: false })
      if (error) throw error
      setRequests(data ?? [])
    } catch (e) {
      showToast(e.message, 'error')
    }
  }, [])

  const loadAuditLog = useCallback(async (page = 1, filter = 'all', employeeIds = null) => {
    setAuditLoading(true)
    try {
      const from = (page - 1) * AUDIT_PAGE_SIZE
      const to   = from + AUDIT_PAGE_SIZE - 1

      // When searching by employee we restrict to entries tied to that
      // person's leave requests. Approve/reject/adjust entries link to an
      // employee only via leave_requests, so we inner-join it and match on
      // its owner (leave_requests.user_id). Entries with no request (e.g.
      // system seeds) don't belong to a single employee and are excluded
      // from a targeted search by design.
      const searching = Array.isArray(employeeIds)
      if (searching && employeeIds.length === 0) {
        // Search term matched no employees — show an empty result set.
        setAuditLog([])
        setAuditTotal(0)
        return
      }

      const reqEmbed = searching
        ? `leave_requests!inner (
            start_date, end_date, days_requested, hours_requested, user_id,
            user:users!leave_requests_user_id_fkey ( full_name ),
            leave_types ( name, color )
          )`
        : `leave_requests (
            start_date, end_date, days_requested, hours_requested,
            user:users!leave_requests_user_id_fkey ( full_name ),
            leave_types ( name, color )
          )`

      let query = supabase
        .from('leave_audit_log')
        .select(`
          id, action, note, created_at, performed_by_name,
          leave_request_id,
          ${reqEmbed}
        `, { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(from, to)

      if (filter !== 'all') query = query.eq('action', filter)
      if (searching) query = query.in('leave_requests.user_id', employeeIds)

      const { data, error, count } = await query
      if (error) throw error
      setAuditLog(data ?? [])
      setAuditTotal(count ?? 0)
    } catch (e) {
      showToast(e.message, 'error')
    } finally {
      setAuditLoading(false)
    }
  }, [AUDIT_PAGE_SIZE])

  const loadEmpList = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('users')
        .select('*') // includes deleted_at once migration_15 has run
        .order('full_name')
      if (error) throw error
      setEmpList(data ?? [])
    } catch (e) {
      showToast(e.message, 'error')
    }
  }, [])

  const openAction = (id, action) => {
    setActionNote('')
    setActionModal({ id, action })
  }

  const confirmAction = async () => {
    if (!actionModal) return
    const { id, action } = actionModal
    try {
      const { data: { user } } = await supabase.auth.getUser()

      // Map action to new status
      const newStatus =
        action === 'approve'              ? 'approved'  :
        action === 'reject'               ? 'rejected'  :
        action === 'approve_cancellation' ? 'cancelled' :
        action === 'reject_cancellation'  ? 'approved'  : null

      if (!newStatus) throw new Error('Unknown action')

      const { error } = await supabase
        .from('leave_requests')
        .update({
          status:      newStatus,
          approver_id: user?.id,
          admin_note:  actionNote.trim() || null,
        })
        .eq('id', id)
      if (error) throw error

      // Write audit log entry
      const performer = empList.find(e => e.id === user?.id)
      await supabase.from('leave_audit_log').insert({
        leave_request_id:  id,
        action:            action,
        performed_by:      user?.id,
        performed_by_name: performer?.full_name ?? user?.email ?? 'Unknown',
        note:              actionNote.trim() || null,
      })

      const toastMsg = {
        approve:              'Request approved',
        reject:               'Request rejected',
        approve_cancellation: 'Cancellation approved — days restored',
        reject_cancellation:  'Cancellation rejected — leave reinstated',
      }[action]

      // ── Email the requester with the outcome (fire-and-forget) ──
      const reqRow = requests.find(r => r.id === id)
      if (reqRow?.user?.email) {
        const outcome = {
          approve:              { word: 'approved',  colour: '#0F6E56' },
          reject:               { word: 'rejected',  colour: '#A32D2D' },
          approve_cancellation: { word: 'cancelled — your days have been restored', colour: '#374151' },
          reject_cancellation:  { word: 'kept in place — your cancellation request was declined', colour: '#374151' },
        }[action]
        const when = reqRow.hours_requested
          ? `${new Date(reqRow.start_date).toLocaleDateString(undefined, { day:'numeric', month:'short', year:'numeric' })} (${reqRow.hours_requested}h)`
          : `${new Date(reqRow.start_date).toLocaleDateString(undefined, { day:'numeric', month:'short', year:'numeric' })} – ${new Date(reqRow.end_date).toLocaleDateString(undefined, { day:'numeric', month:'short', year:'numeric' })} (${reqRow.days_requested} days)`
        sendEmail({
          to: reqRow.user.email,
          subject: `Your leave request has been ${action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'updated'}`,
          html: emailShell('Leave request update', `
            <p style="margin:0 0 14px;">Hi ${reqRow.user.full_name?.split(' ')[0] ?? 'there'}, your leave request has been
            <strong style="color:${outcome.colour};">${outcome.word}</strong>.</p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;">
              <tr>
                <td style="padding:8px 14px;font-size:13px;color:#6b7280;white-space:nowrap;vertical-align:top;">Type</td>
                <td style="padding:8px 14px;font-size:13px;color:#111827;font-weight:500;">${reqRow.leave_types?.name ?? 'Leave'}</td>
              </tr>
              <tr>
                <td style="padding:8px 14px;font-size:13px;color:#6b7280;white-space:nowrap;vertical-align:top;">When</td>
                <td style="padding:8px 14px;font-size:13px;color:#111827;font-weight:500;">${when}</td>
              </tr>
              ${actionNote.trim() ? `<tr>
                <td style="padding:8px 14px;font-size:13px;color:#6b7280;white-space:nowrap;vertical-align:top;">Note from your manager</td>
                <td style="padding:8px 14px;font-size:13px;color:#111827;font-weight:500;">${actionNote.trim()}</td>
              </tr>` : ''}
            </table>
          `, { badge: {
            approve:              EMAIL_BADGES.approved,
            reject:               EMAIL_BADGES.rejected,
            approve_cancellation: EMAIL_BADGES.cancelled,
            reject_cancellation:  EMAIL_BADGES.approved,
          }[action] }),
        })
      }

      showToast(toastMsg)
      setActionModal(null)
      setActionNote('')
      await Promise.all([loadRequests(), loadAuditLog()])
    } catch (e) {
      showToast(e.message, 'error')
    }
  }

  const exportAuditCSV = async () => {
    try {
      // Fetch all records for export (no pagination)
      let query = supabase
        .from('leave_audit_log')
        .select(`
          id, action, note, created_at, performed_by_name,
          leave_requests (
            start_date, end_date, days_requested, hours_requested,
            user:users!leave_requests_user_id_fkey ( full_name ),
            leave_types ( name )
          )
        `)
        .order('created_at', { ascending: false })

      if (auditFilter !== 'all') query = query.eq('action', auditFilter)

      const { data, error } = await query
      if (error) throw error

      const rows = (data ?? []).map(a => ({
        'Date':        new Date(a.created_at).toLocaleDateString('en-GB'),
        'Time':        new Date(a.created_at).toLocaleTimeString('en-GB', { hour:'2-digit', minute:'2-digit' }),
        'Action':      a.action ?? '',
        'Employee':    a.leave_requests?.user?.full_name ?? '',
        'Leave type':  a.leave_requests?.leave_types?.name ?? '',
        'Start date':  a.leave_requests?.start_date ?? '',
        'End date':    a.leave_requests?.end_date ?? '',
        'Duration':    a.leave_requests?.hours_requested
                         ? `${a.leave_requests.hours_requested}h`
                         : a.leave_requests?.days_requested
                         ? `${a.leave_requests.days_requested} days`
                         : '',
        'Actioned by': a.performed_by_name ?? '',
        'Note':        a.note ?? '',
      }))

      const headers = Object.keys(rows[0] ?? {})
      const csv = [
        headers.join(','),
        ...rows.map(r => headers.map(h => `"${String(r[h]).replace(/"/g, '""')}"`).join(','))
      ].join('\n')

      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
      const url  = URL.createObjectURL(blob)
      const a    = document.createElement('a')
      a.href     = url
      a.download = `audit-log-${new Date().toISOString().slice(0,10)}.csv`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      showToast(`Exported ${rows.length} audit entries`)
    } catch (e) {
      showToast(e.message, 'error')
    }
  }

  const saveEmployee = async () => {
    if (!empForm.full_name.trim()) { showToast('Name is required', 'error'); return }
    try {
      const payload = {
        full_name: empForm.full_name.trim(),
        role: empForm.role,
        company: empForm.company.trim() || null,
        department: empForm.department.trim() || null,
        manager_id: empForm.manager_id || null,
      }
      const { error } = await supabase
        .from('users')
        .update(payload)
        .eq('id', empEditing)
      if (error) throw error
      showToast('Employee updated')
      setEmpModal(false)
      setEmpEditing(null)
      await Promise.all([loadEmpList(), loadEmployees()])
    } catch (e) {
      showToast(e.message, 'error')
    }
  }

  const loadPendingInvites = useCallback(async () => {
    setInvitesLoading(true)
    try {
      const { data, error } = await supabase
        .from('invite_tokens')
        .select('id, email, full_name, role, department, company, token, expires_at, accepted_at, created_at')
        .is('accepted_at', null)
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false })
      if (error) throw error
      setPendingInvites(data ?? [])
    } catch {
      setPendingInvites([])
    } finally {
      setInvitesLoading(false)
    }
  }, [])

  const createUser = async () => {
    const email = addUserForm.email.trim().toLowerCase()
    const name  = addUserForm.full_name.trim()
    if (!name)  { showToast('Full name is required', 'error'); return }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showToast('Valid email is required', 'error'); return
    }
    setAddUserBusy(true)
    setInviteLink(null)
    try {
      const { data: { user: currentUser } } = await supabase.auth.getUser()

      // Step 1: Write the invite token row so the auth trigger
      // can pick up the role/dept when the user signs in
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
      const { error: tokenErr } = await supabase
        .from('invite_tokens')
        .upsert({
          email,
          full_name:   name,
          role:        addUserForm.role,
          department:  addUserForm.department.trim() || null,
          company:     addUserForm.company.trim()    || null,
          manager_id:  addUserForm.manager_id        || null,
          invited_by:  currentUser?.id,
          expires_at:  expiresAt,
          accepted_at: null,
        }, { onConflict: 'email' })
      if (tokenErr) throw tokenErr

      // Step 2: Email a 6-digit code via Supabase OTP (the Magic Link /
      // Confirm signup templates show {{ .Token }}). Works even when public
      // sign-ups are disabled. The new starter enters it under
      // "Have an invite code?" on the sign-in page and sets a password.
      const { error: otpErr } = await supabase.auth.signInWithOtp({
        email,
        options: {
          emailRedirectTo: window.location.origin,
          shouldCreateUser: true, // creates the auth user if they don't exist
          data: { full_name: name, role: addUserForm.role },
        },
      })
      if (otpErr) throw otpErr

      setInviteLink({ email, name, emailSent: true })
      showToast(`Invite email sent to ${email}`)
      await loadPendingInvites()
      await loadEmpList()

    } catch (e) {
      showToast(e.message, 'error')
    } finally {
      setAddUserBusy(false)
    }
  }

  // Soft-delete via api/delete-user.js (service role): hides them from
  // Employees and the calendar, blocks sign-in / resets / emails, keeps
  // their leave history and audit log.
  const deleteUser = async () => {
    if (!deleteTarget) return
    setDeleteBusy(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch('/api/delete-user', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token ?? ''}`,
        },
        body: JSON.stringify({ userId: deleteTarget.id }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `Delete failed (${res.status})`)
      showToast(`${deleteTarget.full_name} deleted`)
      setDeleteTarget(null)
      await Promise.all([loadEmpList(), loadEmployees(), loadPendingInvites(), loadRequests()])
    } catch (e) {
      showToast(e.message, 'error')
    } finally {
      setDeleteBusy(false)
    }
  }

  // Preview the working days the database will count (weekends and
  // public holidays excluded — the same calculation it applies on save).
  useEffect(() => {
    const { start, end } = addLeaveForm
    if (!addLeaveModal || !start || !end || end < start) { setAddLeaveDays(null); return }
    let cancelled = false
    supabase.rpc('calculate_leave_days', { p_start: start, p_end: end })
      .then(({ data, error }) => { if (!cancelled) setAddLeaveDays(error ? null : Number(data)) })
    return () => { cancelled = true }
  }, [addLeaveModal, addLeaveForm.start, addLeaveForm.end])

  // Recorded as approved via api/add-leave.js, which goes through the
  // normal approval triggers so balances update exactly as usual.
  const addLeaveForEmployee = async () => {
    const f = addLeaveForm
    if (!f.userId) { showToast('Pick an employee', 'error'); return }
    if (!f.typeId) { showToast('Pick a leave type', 'error'); return }
    if (!f.start || !f.end) { showToast('Pick a start and end date', 'error'); return }
    if (f.end < f.start) { showToast("End date can't be before the start date", 'error'); return }
    setAddLeaveBusy(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch('/api/add-leave', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token ?? ''}`,
        },
        body: JSON.stringify({
          userId: f.userId, leaveTypeId: f.typeId,
          start: f.start, end: f.end, note: f.note,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `Could not add leave (${res.status})`)
      const { name, type, days } = body.data
      showToast(`${type} added for ${name} — ${days} working day${days === 1 ? '' : 's'}`)
      setAddLeaveModal(false)
      setAddLeaveForm(emptyAddLeave)
      await Promise.all([loadRequests(), loadAllowances(alYear)])
    } catch (e) {
      showToast(e.message, 'error')
    } finally {
      setAddLeaveBusy(false)
    }
  }

  const revokeInvite = async (id) => {
    if (!window.confirm('Revoke this invite?')) return
    const { error } = await supabase.from('invite_tokens').delete().eq('id', id)
    if (error) { showToast(error.message, 'error'); return }
    showToast('Invite revoked')
    await loadPendingInvites()
  }

  // Emails a fresh 6-digit code to someone already added (the auth user
  // exists from the original invite, so shouldCreateUser is off).
  const resendInviteCode = async (email) => {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: false },
    })
    if (error) { showToast(error.message, 'error'); return }
    showToast(`New code sent to ${email}`)
  }

  const loadSettings = useCallback(async () => {
    try {
      const { data } = await supabase
        .from('company_settings')
        .select('key, value')
      if (data) {
        const hys = data.find(s => s.key === 'holiday_year_start')
        if (hys) setHolidayYearStart(hys.value)
        const re  = data.find(s => s.key === 'rollover_enabled')
        if (re)  setRolloverEnabled(re.value === 'true')
        const rm  = data.find(s => s.key === 'rollover_max_days')
        if (rm)  setRolloverMaxDays(rm.value)
        const rx  = data.find(s => s.key === 'rollover_expiry_months')
        if (rx)  setRolloverExpiryMonths(rx.value)
      }
    } catch (e) {
      // Settings table may not exist yet — silently ignore
    }
  }, [])

  const saveSetting = async (key, value) => {
    const { data: { user } } = await supabase.auth.getUser()
    const { error } = await supabase
      .from('company_settings')
      .upsert({ key, value: String(value), updated_by: user?.id, updated_at: new Date().toISOString() },
        { onConflict: 'key' })
    if (error) throw error
  }

  const saveRolloverSettings = async () => {
    setRolloverSaving(true)
    try {
      await Promise.all([
        saveSetting('rollover_enabled',       String(rolloverEnabled)),
        saveSetting('rollover_max_days',      rolloverMaxDays),
        saveSetting('rollover_expiry_months', rolloverExpiryMonths),
      ])
      showToast('Rollover settings saved')
    } catch (e) {
      showToast(e.message, 'error')
    } finally {
      setRolloverSaving(false)
    }
  }

  const previewRollover = async () => {
    setRolloverRunning(true)
    setRolloverPreview(null)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      // Always roll FROM the previous holiday year (the one that just ended)
      const fromYear = holidayYearLabel - 1
      const { data, error } = await supabase.rpc('process_year_end_rollover', {
        p_from_year:    fromYear,
        p_performed_by: user?.id,
      })
      if (error) throw error
      setRolloverPreview(data ?? [])
      showToast(`Rollover processed — ${(data??[]).filter(r=>!r.skipped).length} rows created`)
    } catch (e) {
      showToast(e.message, 'error')
    } finally {
      setRolloverRunning(false)
    }
  }

  const loadPublicHolidays = useCallback(async () => {
    setPhLoading(true)
    try {
      const { data, error } = await supabase
        .from('public_holidays')
        .select('*')
        .order('date', { ascending: true })
      if (error) throw error
      setPublicHolidays(data ?? [])
    } catch (e) {
      // Table may not exist yet
      setPublicHolidays([])
    } finally {
      setPhLoading(false)
    }
  }, [])

  // Fetch from gov.uk API — free, no key needed
  const fetchFromGovUK = async () => {
    setPhImporting(true)
    setPhApiHolidays([])
    try {
      const res  = await fetch('https://www.gov.uk/bank-holidays.json')
      const data = await res.json()
      const regionKey = phRegion === 'england-and-wales' ? 'england-and-wales'
        : phRegion === 'scotland' ? 'scotland' : 'northern-ireland'
      const events = data[regionKey]?.events ?? []
      const filtered = events
        .filter(e => new Date(e.date).getFullYear() === phYear)
        .map(e => ({ date: e.date, name: e.title, notes: e.notes ?? '', bunting: e.bunting ?? false }))
      setPhApiHolidays(filtered)
      showToast(`Found ${filtered.length} holidays for ${phYear}`)
    } catch (e) {
      showToast('Failed to fetch from gov.uk: ' + e.message, 'error')
    } finally {
      setPhImporting(false)
    }
  }

  const importHolidays = async () => {
    if (!phApiHolidays.length) return
    setPhImporting(true)
    try {
      const rows = phApiHolidays.map(h => ({
        date:    h.date,
        name:    h.name,
        region:  phRegion,
        notes:   h.notes || null,
        bunting: h.bunting,
      }))
      const { error } = await supabase
        .from('public_holidays')
        .upsert(rows, { onConflict: 'date,region' })
      if (error) throw error
      showToast(`Imported ${rows.length} public holidays`)
      setPhApiHolidays([])
      await loadPublicHolidays()
    } catch (e) {
      showToast(e.message, 'error')
    } finally {
      setPhImporting(false)
    }
  }

  const deleteHoliday = async (id) => {
    const { error } = await supabase.from('public_holidays').delete().eq('id', id)
    if (error) { showToast(error.message, 'error'); return }
    showToast('Holiday removed')
    setPublicHolidays(prev => prev.filter(h => h.id !== id))
  }

  const saveHolidayYearStart = async (value) => {
    setHolidayYearSaving(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      const { error } = await supabase
        .from('company_settings')
        .upsert({ key: 'holiday_year_start', value, updated_by: user?.id, updated_at: new Date().toISOString() },
          { onConflict: 'key' })
      if (error) throw error
      setHolidayYearStart(value)
      showToast('Holiday year start saved')
    } catch (e) {
      showToast(e.message, 'error')
    } finally {
      setHolidayYearSaving(false)
    }
  }

  const loadLeaveTypes = useCallback(async () => {
    setLtLoading(true)
    try {
      const { data, error } = await supabase
        .from('leave_types')
        .select('*')
        .order('name')
      if (error) throw error
      setLeaveTypes(data)
    } catch (e) {
      showToast(e.message, 'error')
    } finally {
      setLtLoading(false)
    }
  }, [])

  const loadEntitlements = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('leave_type_entitlements')
        .select('*, leave_types(name, color)')
        .order('leave_type_id')
      if (error) throw error
      setEntitlements(data)
    } catch (e) {
      showToast(e.message, 'error')
    }
  }, [])

  const loadAllowances = useCallback(async (yr) => {
    try {
      const { data, error } = await supabase
        .from('v_leave_balances')
        .select('*')
        .or(`year.eq.${yr},and(year.eq.${yr + 1},notes.like.Rollover from ${yr}*)`)
        .order('full_name')
      if (error) throw error
      // Hide deleted users' balances (their rows stay in the database).
      // Errors (e.g. before migration_15) just mean nothing is filtered.
      const { data: deleted } = await supabase
        .from('users').select('id').not('deleted_at', 'is', null)
      const deletedIds = new Set((deleted ?? []).map(u => u.id))
      setAllowances((data ?? []).filter(a => !deletedIds.has(a.user_id)))
      // Errors (e.g. before migration_17) just mean no extras are shown.
      const { data: ex } = await supabase.from('leave_allowance_extras').select('*').order('created_at')
      setExtras(ex ?? [])
    } catch (e) {
      showToast(e.message, 'error')
    }
  }, [])

  const loadEmployees = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('users')
        .select('*')
        .order('full_name')
      if (error) throw error
      setEmployees((data ?? []).filter(e => !e.deleted_at))
    } catch (e) {
      showToast(e.message, 'error')
    }
  }, [])

  useEffect(() => {
    loadSettings()
    loadHolidayYear()
    loadLeaveTypes()
    loadEntitlements()
    loadAllowances(alYear)
    loadEmployees()
    loadRequests()
    // Initial audit-log load is handled by the dedicated page/filter/search effect below.
    loadEmpList()
    loadPublicHolidays()
    loadPendingInvites()
    supabase.auth.getUser().then(({ data }) => setMyId(data?.user?.id ?? null))
  }, [loadSettings, loadHolidayYear, loadLeaveTypes, loadEntitlements, loadAllowances, loadEmployees, loadRequests, loadAuditLog, loadEmpList, loadPublicHolidays, loadPendingInvites])

  // Reload allowances whenever the selected year changes
  useEffect(() => {
    loadAllowances(alYear)
  }, [alYear, loadAllowances])

  // Reload audit log when page, action filter, or employee search changes.
  // The employee search is resolved client-side against the already-loaded
  // employee list (name/email) into a set of user ids, then applied
  // server-side so pagination and totals stay correct. Debounced so typing
  // doesn't fire a request per keystroke.
  useEffect(() => {
    const run = () => {
      const term = auditSearch.trim().toLowerCase()
      const employeeIds = term
        ? empList
            .filter(e =>
              (e.full_name || '').toLowerCase().includes(term) ||
              (e.email || '').toLowerCase().includes(term))
            .map(e => e.id)
        : null
      loadAuditLog(auditPage, auditFilter, employeeIds)
    }
    const t = setTimeout(run, auditSearch.trim() ? 300 : 0)
    return () => clearTimeout(t)
  }, [auditPage, auditFilter, auditSearch, empList, loadAuditLog])

  const saveLeaveType = async () => {
    if (!ltForm.name.trim()) return
    const newDays = ltForm.days === '' ? null : +ltForm.days
    const oldDays = ltEditing ? leaveTypes.find(l => l.id === ltEditing)?.max_days_per_year ?? null : null
    try {
      if (ltEditing) {
        const { error } = await supabase.from('leave_types').update({
          name: ltForm.name,
          max_days_per_year: newDays,
          color: ltForm.color,
          requires_approval: ltForm.approval,
          rollover_eligible: ltForm.rollover,
        }).eq('id', ltEditing)
        if (error) throw error
        showToast('Leave type updated')
      } else {
        const { error } = await supabase.from('leave_types').insert({
          name: ltForm.name,
          max_days_per_year: newDays,
          color: ltForm.color,
          requires_approval: ltForm.approval,
          rollover_eligible: ltForm.rollover,
        })
        if (error) throw error
        showToast('Leave type added')
      }
      setLtModal(false)
      setLtEditing(null)
      await Promise.all([loadLeaveTypes(), loadEntitlements()])
      if (ltEditing && oldDays != null && newDays != null && oldDays !== newDays) {
        await offerAllowanceSync(ltEditing, ltForm.name, oldDays, newDays)
      }
    } catch (e) {
      showToast(e.message, 'error')
    }
  }

  // After a leave type's days change, show who already has an allowance
  // on the old value and offer to move them to the new one.
  const offerAllowanceSync = async (typeId, typeName, oldDays, newDays) => {
    const { data, error } = await supabase.rpc('sync_leave_type_allowances', {
      p_leave_type_id: typeId,
      p_from_year:     holidayYearLabel,
      p_old_days:      oldDays,
      p_performed_by:  null,
      p_apply:         false,
    })
    if (error) { showToast(error.message, 'error'); return }
    const rows = data ?? []
    if (rows.some(r => r.status !== 'custom')) setSyncPrompt({ typeId, typeName, oldDays, newDays, rows })
  }

  const applyAllowanceSync = async () => {
    setSyncBusy(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      const { data, error } = await supabase.rpc('sync_leave_type_allowances', {
        p_leave_type_id: syncPrompt.typeId,
        p_from_year:     holidayYearLabel,
        p_old_days:      syncPrompt.oldDays,
        p_performed_by:  user?.id,
        p_apply:         true,
      })
      if (error) throw error
      const updated = (data ?? []).filter(r => r.status === 'update').length
      showToast(`Updated ${updated} ${syncPrompt.typeName} allowance${updated === 1 ? '' : 's'} to ${syncPrompt.newDays} days`)
      setSyncPrompt(null)
      await loadAllowances(alYear)
    } catch (e) {
      showToast(e.message, 'error')
    } finally {
      setSyncBusy(false)
    }
  }

  const deleteLeaveType = async (id) => {
    if (!window.confirm('Delete this leave type? This will also remove related entitlements.')) return
    try {
      const { error } = await supabase.from('leave_types').delete().eq('id', id)
      if (error) throw error
      showToast('Leave type deleted')
      await Promise.all([loadLeaveTypes(), loadEntitlements()])
    } catch (e) {
      showToast(e.message, 'error')
    }
  }

  const saveEntitlement = async () => {
    if (!entForm.typeId || !entForm.days) return
    try {
      const { error } = await supabase.from('leave_type_entitlements').upsert({
        leave_type_id: entForm.typeId,
        role: entForm.role,
        default_days: +entForm.days,
      }, { onConflict: 'leave_type_id,role' })
      if (error) throw error
      showToast('Entitlement saved')
      setEntModal(false)
      await loadEntitlements()
    } catch (e) {
      showToast(e.message, 'error')
    }
  }

  const deleteEntitlement = async (id) => {
    try {
      const { error } = await supabase.from('leave_type_entitlements').delete().eq('id', id)
      if (error) throw error
      showToast('Rule removed')
      await loadEntitlements()
    } catch (e) {
      showToast(e.message, 'error')
    }
  }

  const saveAllowance = async () => {
    if (!alForm.userId || !alForm.typeId || !alForm.total) return
    try {
      // total_days here is the base; the database adds any extras.
      const { error } = await supabase.from('leave_allowances').insert({
        user_id: alForm.userId,
        leave_type_id: alForm.typeId,
        year: alForm.year,
        total_days: +alForm.total,
        used_days: 0,
      })
      if (error) throw error
      showToast('Allowance added')
      setAlModal(false)
      await loadAllowances(alYear)
    } catch (e) {
      showToast(e.message, 'error')
    }
  }

  // Extras that apply to one person / leave type / holiday year.
  const extrasFor = (userId, typeId, year) => extras.filter(x =>
    x.user_id === userId && x.leave_type_id === typeId &&
    x.from_year <= year && (x.to_year == null || x.to_year >= year))

  // What someone gets before extras: their role's rule, else the leave type's days.
  const defaultDaysFor = (role, typeId) =>
    entitlements.find(e => e.leave_type_id === typeId && e.role === role)?.default_days
      ?? leaveTypes.find(l => l.id === typeId)?.max_days_per_year ?? null

  const openAdjust = (a) => {
    const extraTotal = extrasFor(a.user_id, a.leave_type_id, a.year).reduce((n, x) => n + +x.days, 0)
    setAdjustTarget(a)
    setBaseForm(String(+a.total_days - extraTotal))
    setExtraForm({ days: '', reason: '', recurring: false })
  }

  // Runs an allowance RPC, then refreshes and keeps the adjust modal on the same row.
  const runAdjust = async (fn, args, message) => {
    setAdjustBusy(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      const { error } = await supabase.rpc(fn, { ...args, p_performed_by: user?.id })
      if (error) throw error
      showToast(message)
      await loadAllowances(alYear)
      return true
    } catch (e) {
      showToast(e.message, 'error')
      return false
    } finally {
      setAdjustBusy(false)
    }
  }

  const saveBase = () => runAdjust('set_allowance_base', {
    p_user_id: adjustTarget.user_id,
    p_leave_type_id: adjustTarget.leave_type_id,
    p_year: adjustTarget.year,
    p_base_days: +baseForm,
    p_note: null,
  }, 'Base updated')

  const addExtra = async () => {
    if (!extraForm.days || +extraForm.days === 0 || !extraForm.reason.trim()) return
    const ok = await runAdjust('add_allowance_extra', {
      p_user_id: adjustTarget.user_id,
      p_leave_type_id: adjustTarget.leave_type_id,
      p_days: +extraForm.days,
      p_reason: extraForm.reason,
      p_from_year: adjustTarget.year,
      p_recurring: extraForm.recurring,
    }, 'Extra days added')
    if (ok) setExtraForm({ days: '', reason: '', recurring: false })
  }

  const removeExtra = (x) => runAdjust('remove_allowance_extra', {
    p_extra_id: x.id,
    p_from_year: adjustTarget.year,
  }, 'Extra days removed')

  const seedAllowances = async () => {
    setSeedLoading(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      const { data, error } = await supabase.rpc('seed_annual_allowances', {
        p_year:         seedYear,
        p_performed_by: user?.id,
      })
      if (error) throw error
      await loadAllowances(alYear)
      const created = Array.isArray(data) ? data.filter(r => !r.skipped).length : 0
      showToast(`Seeded ${created} allowances for holiday year ${seedYear}`)
    } catch (e) {
      showToast(e.message, 'error')
    } finally {
      setSeedLoading(false)
    }
  }

  const navItems = [
    { id: 'overview',     label: 'Overview',      dot: '#1D9E75' },
    { id: 'requests',     label: 'Requests',      dot: '#E24B4A' },
    { id: 'employees',    label: 'Employees',     dot: '#6366F1' },
    { id: 'leave-types',  label: 'Leave types',   dot: '#378ADD' },
    { id: 'entitlements', label: 'Entitlements',  dot: '#BA7517' },
    { id: 'allowances',   label: 'Allowances',    dot: '#D4537E' },
    { id: 'audit',            label: 'Audit log',       dot: '#6b7280' },
    { id: 'public-holidays',  label: 'Public holidays', dot: '#0EA5E9' },
    { id: 'rollover',          label: 'Rollover rules',    dot: '#8B5CF6' },
    { id: 'rollover-balances', label: 'Rollover balances', dot: '#6D28D9' },
    { id: 'ai-review',        label: 'AI review',       dot: '#7F77DD' },
  ]

  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', fontSize: 14, color: '#111', position: 'relative' }}>

      {toast && (
        <div style={{
          position: 'absolute', top: 12, right: 12, zIndex: 100,
          background: toast.type === 'error' ? '#fee2e2' : '#d1fae5',
          color: toast.type === 'error' ? '#991b1b' : '#065f46',
          padding: '0.6rem 1rem', borderRadius: 8, fontSize: 13,
          border: `0.5px solid ${toast.type === 'error' ? '#fca5a5' : '#6ee7b7'}`,
          boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
        }}>
          {toast.msg}
        </div>
      )}

      <div style={{
        display: 'grid', gridTemplateColumns: '200px 1fr',
        minHeight: 600, border: '0.5px solid #e5e7eb', borderRadius: 12, overflow: 'hidden',
        background: '#fff',
      }}>

        <nav style={{ background: '#fafafa', borderRight: '0.5px solid #e5e7eb', padding: '1.25rem 0', display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontSize: 11, fontWeight: 500, color: '#9ca3af', letterSpacing: '.08em', padding: '0 1rem 0.75rem', textTransform: 'uppercase' }}>
            Leave admin
          </div>
          {navItems.map(n => (
            <div key={n.id} onClick={() => setTab(n.id)} style={{
              display: 'flex', alignItems: 'center', gap: 10,
              padding: '0.6rem 1rem', fontSize: 13, cursor: 'pointer',
              color: tab === n.id ? '#111' : '#6b7280',
              background: tab === n.id ? '#fff' : 'transparent',
              borderLeft: `2px solid ${tab === n.id ? '#1D9E75' : 'transparent'}`,
              fontWeight: tab === n.id ? 500 : 400,
              transition: 'all .15s',
            }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: n.dot, flexShrink: 0 }} />
              {n.label}
            </div>
          ))}
          <div style={{ marginTop: 'auto', padding: '1rem', borderTop: '0.5px solid #e5e7eb' }}>
            <div style={{ fontSize: 11, color: '#9ca3af' }}>Holiday year</div>
            <div style={{ fontSize: 20, fontWeight: 500 }}>{holidayYearLabel}</div>
            {holidayYearStartDate && holidayYearEndDate && (
              <div style={{ fontSize: 10, color: '#9ca3af', marginTop: 2 }}>
                {new Date(holidayYearStartDate).toLocaleDateString('en-GB', { day:'numeric', month:'short' })} – {new Date(holidayYearEndDate).toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' })}
              </div>
            )}
          </div>
        </nav>

        <main style={{ padding: '1.5rem', overflowY: 'auto' }}>

          {tab === 'requests' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '1.25rem' }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 500 }}>Leave requests</div>
                  <div style={{ fontSize: 13, color: '#6b7280', marginTop: 2 }}>Review and approve or reject employee requests</div>
                  <div style={{ marginTop: 10 }}>
                    <Btn size="sm" variant="primary" onClick={() => {
                      setAddLeaveForm(emptyAddLeave)
                      setAddLeaveModal(true)
                    }}>+ Add leave for employee</Btn>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 4, padding: 3, background: '#f3f4f6', borderRadius: 8 }}>
                  {[
                    { value: 'pending',              label: 'Pending' },
                    { value: 'cancellation_pending', label: 'Cancellations' },
                    { value: 'approved',             label: 'Approved' },
                    { value: 'rejected',             label: 'Rejected' },
                    { value: 'all',                  label: 'All' },
                  ].map(f => {
                    const count = (f.value === 'pending' || f.value === 'cancellation_pending')
                      ? requests.filter(r => r.status === f.value).length
                      : 0
                    return (
                      <button key={f.value} onClick={() => setReqFilter(f.value)} style={{
                        fontSize: 12, padding: '0.3rem 0.7rem', border: 'none', cursor: 'pointer',
                        background: reqFilter === f.value ? '#fff' : 'transparent',
                        borderRadius: 6, fontFamily: 'inherit',
                        color: reqFilter === f.value ? '#111' : '#6b7280',
                        fontWeight: reqFilter === f.value ? 500 : 400,
                        boxShadow: reqFilter === f.value ? '0 1px 2px rgba(0,0,0,0.06)' : 'none',
                        whiteSpace: 'nowrap',
                      }}>{f.label}{count > 0 ? ` (${count})` : ''}</button>
                    )
                  })}
                </div>
              </div>

              <Table headers={['Employee', 'Type', 'Dates', 'Duration', 'Reason', 'Admin note', 'Status', 'Actions']} empty="No requests found">
                {requests
                  .filter(r => reqFilter === 'all' || r.status === reqFilter)
                  .map(r => (
                  <TR key={r.id}>
                    <TD>
                      <div style={{ fontWeight: 500 }}>{r.user?.full_name ?? '—'}</div>
                      <div style={{ fontSize: 11, color: '#9ca3af', textTransform: 'capitalize' }}>{r.user?.role}</div>
                    </TD>
                    <TD>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Swatch color={r.leave_types?.color} />
                        {r.leave_types?.name}
                        {r.conflict_flag && (
                          <span title={r.conflict_detail ?? 'Department conflict detected'} style={{ fontSize: 10, background: '#FAEEDA', color: '#854F0B', padding: '1px 6px', borderRadius: 8, cursor: 'help' }}>⚠ conflict</span>
                        )}
                      </div>
                    </TD>
                    <TD style={{ whiteSpace: 'nowrap' }}>
                      {new Date(r.start_date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                      {r.start_date !== r.end_date && <> → {new Date(r.end_date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</>}
                    </TD>
                    <TD style={{ whiteSpace: 'nowrap' }}>
                      {r.hours_requested ? `${r.hours_requested}h` : `${r.days_requested} day${r.days_requested === 1 ? '' : 's'}`}
                    </TD>
                    <TD style={{ color: '#6b7280', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.reason || '—'}
                    </TD>
                    <TD style={{ maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.admin_note
                        ? <span style={{ fontSize: 11, padding: '2px 7px', borderRadius: 5, ...(r.status === 'rejected' ? { background: '#FCEBEB', color: '#A32D2D' } : { background: '#E1F5EE', color: '#0F6E56' }) }}>{r.admin_note}</span>
                        : <span style={{ color: '#d1d5db' }}>—</span>}
                    </TD>
                    <TD>
                      <Badge variant={
                        r.status === 'approved'             ? 'green' :
                        r.status === 'rejected'             ? 'red'   :
                        r.status === 'cancelled'            ? 'gray'  :
                        r.status === 'cancellation_pending' ? 'amber' : 'amber'
                      }>
                        {r.status === 'cancellation_pending' ? 'Cancellation requested' : r.status}
                      </Badge>
                    </TD>
                    <TD>
                      {r.status === 'pending' && (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <Btn size="sm" variant="primary" onClick={() => openAction(r.id, 'approve')}>Approve</Btn>
                          <Btn size="sm" variant="danger"  onClick={() => openAction(r.id, 'reject')}>Reject</Btn>
                        </div>
                      )}
                      {r.status === 'cancellation_pending' && (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <Btn size="sm" variant="primary" onClick={() => openAction(r.id, 'approve_cancellation')}>Approve cancellation</Btn>
                          <Btn size="sm" variant="danger"  onClick={() => openAction(r.id, 'reject_cancellation')}>Reject cancellation</Btn>
                        </div>
                      )}
                    </TD>
                  </TR>
                ))}
              </Table>
            </div>
          )}

          {tab === 'employees' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '1.25rem' }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 500 }}>Employees</div>
                  <div style={{ fontSize: 13, color: '#6b7280', marginTop: 2 }}>Manage employee details, roles, departments and managers</div>
                </div>
                <Btn variant="primary" size="sm" onClick={() => {
                  setAddUserForm({ full_name:'', email:'', role:'employee', department:'', company:'', manager_id:'' })
                  setInviteLink(null)
                  setAddUserModal(true)
                }}>+ Add user</Btn>
              </div>

              {/* Active employees */}
              <Table headers={['Name', 'Email', 'Role', 'Department', 'Manager', 'Actions']} empty="No employees found">
                {activeEmps.map(e => {
                  const mgr = empList.find(m => m.id === e.manager_id)
                  return (
                    <TR key={e.id}>
                      <TD>
                        <div style={{ fontWeight: 500 }}>{e.full_name}</div>
                        <div style={{ fontSize: 11, color: '#9ca3af' }}>{e.company || ''}</div>
                      </TD>
                      <TD style={{ color: '#6b7280', fontSize: 12 }}>{e.email || '—'}</TD>
                      <TD><Badge variant={e.role === 'admin' ? 'blue' : e.role === 'manager' ? 'green' : 'gray'} style={{ textTransform: 'capitalize' }}>{e.role}</Badge></TD>
                      <TD style={{ color: '#6b7280' }}>{e.department || '—'}</TD>
                      <TD style={{ color: '#6b7280' }}>{mgr?.full_name || '—'}</TD>
                      <TD>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <Btn size="sm" onClick={() => {
                            setEmpEditing(e.id)
                            setEmpForm({
                              full_name:   e.full_name  ?? '',
                              role:        e.role       ?? 'employee',
                              company:     e.company    ?? '',
                              department:  e.department ?? '',
                              manager_id:  e.manager_id ?? '',
                            })
                            setEmpModal(true)
                          }}>Edit</Btn>
                          {isAdmin && e.id !== myId && (
                            <Btn size="sm" variant="danger" onClick={() => setDeleteTarget(e)}>Delete</Btn>
                          )}
                        </div>
                      </TD>
                    </TR>
                  )
                })}
              </Table>

              {/* Pending invites */}
              {(invitesLoading || pendingInvites.length > 0) && (
                <div style={{ marginTop: '1.5rem' }}>
                  <div style={{ fontSize: 13, fontWeight: 500, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: 8 }}>
                    Pending invites
                    <span style={{ background: '#FAEEDA', color: '#854F0B', fontSize: 11, padding: '1px 8px', borderRadius: 10, fontWeight: 500 }}>
                      {pendingInvites.length}
                    </span>
                  </div>
                  <Table headers={['Name', 'Email', 'Role', 'Department', 'Expires', 'Actions']} empty="No pending invites">
                    {pendingInvites.map(inv => (
                      <TR key={inv.id}>
                        <TD style={{ fontWeight: 500 }}>{inv.full_name}</TD>
                        <TD style={{ color: '#6b7280', fontSize: 12 }}>{inv.email}</TD>
                        <TD><Badge variant={inv.role === 'admin' ? 'blue' : inv.role === 'manager' ? 'green' : 'gray'}>{inv.role}</Badge></TD>
                        <TD style={{ color: '#6b7280' }}>{inv.department || '—'}</TD>
                        <TD style={{ fontSize: 12, color: '#9ca3af' }}>
                          {new Date(inv.expires_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                        </TD>
                        <TD>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <Btn size="sm" onClick={() => resendInviteCode(inv.email)}>Resend code</Btn>
                            <Btn size="sm" variant="danger" onClick={() => revokeInvite(inv.id)}>Revoke</Btn>
                          </div>
                        </TD>
                      </TR>
                    ))}
                  </Table>
                </div>
              )}
            </div>
          )}

          {tab === 'audit' && (
            <div>
              <div style={{ display:'flex', alignItems:'flex-start', justifyContent:'space-between', marginBottom:'1.25rem' }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 500 }}>Audit log</div>
                  <div style={{ fontSize: 13, color: '#6b7280', marginTop: 2 }}>
                    Full history of who approved or rejected each leave request
                    {auditTotal > 0 && <span style={{ marginLeft:8, color:'#9ca3af' }}>({auditTotal} entries)</span>}
                  </div>
                </div>
                <div style={{ display:'flex', gap:8, alignItems:'center' }}>
                  <div style={{ position:'relative' }}>
                    <input
                      value={auditSearch}
                      onChange={e => { setAuditSearch(e.target.value); setAuditPage(1) }}
                      placeholder="Search employee…"
                      style={{ fontSize:12, padding:'0.4rem 1.6rem 0.4rem 0.65rem', border:'0.5px solid #e5e7eb', borderRadius:8, fontFamily:'inherit', width:180 }}
                    />
                    {auditSearch && (
                      <button
                        onClick={() => { setAuditSearch(''); setAuditPage(1) }}
                        title="Clear search"
                        style={{ position:'absolute', right:6, top:'50%', transform:'translateY(-50%)', border:'none', background:'transparent', cursor:'pointer', color:'#9ca3af', fontSize:14, lineHeight:1, padding:0 }}
                      >×</button>
                    )}
                  </div>
                  <select
                    value={auditFilter}
                    onChange={e => { setAuditFilter(e.target.value); setAuditPage(1) }}
                    style={{ fontSize:12, padding:'0.4rem 0.65rem', border:'0.5px solid #e5e7eb', borderRadius:8, fontFamily:'inherit' }}
                  >
                    <option value="all">All actions</option>
                    <option value="approved">Approved</option>
                    <option value="rejected">Rejected</option>
                    <option value="seeded">Seeded</option>
                    <option value="pro_rata_seeded">Pro-rata seeded</option>
                    <option value="adjusted">Adjusted</option>
                    <option value="rollover">Rollover</option>
                    <option value="expired">Expired</option>
                  </select>
                  <Btn size="sm" onClick={exportAuditCSV}>⬇ Export CSV</Btn>
                </div>
              </div>

              {auditLoading ? (
                <div style={{ color: '#9ca3af', fontSize: 13, padding: '2rem', textAlign: 'center' }}>Loading…</div>
              ) : (
                <>
                  <Table headers={['Date & time', 'Action', 'Employee', 'Leave', 'Duration', 'Actioned by', 'Note']} empty="No audit entries yet">
                    {auditLog.map(a => {
                      const req = a.leave_requests
                      return (
                        <TR key={a.id}>
                          <TD style={{ whiteSpace: 'nowrap', color: '#6b7280', fontSize: 12 }}>
                            {new Date(a.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                            <div style={{ fontSize: 11 }}>{new Date(a.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</div>
                          </TD>
                          <TD>
                            <Badge variant={
                              a.action === 'approved'   ? 'green' :
                              a.action === 'rejected'   ? 'red'   :
                              a.action === 'adjusted'   ? 'blue'  :
                              a.action === 'rollover'   ? 'blue'  : 'gray'
                            }>
                              {a.action}
                            </Badge>
                          </TD>
                          <TD style={{ fontWeight: 500 }}>{req?.user?.full_name ?? '—'}</TD>
                          <TD>
                            {req?.leave_types && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <Swatch color={req.leave_types.color} />
                                {req.leave_types.name}
                              </div>
                            )}
                          </TD>
                          <TD style={{ whiteSpace: 'nowrap' }}>
                            {req ? (
                              req.hours_requested
                                ? `${req.hours_requested}h`
                                : `${req.days_requested} day${req.days_requested === 1 ? '' : 's'}`
                            ) : '—'}
                          </TD>
                          <TD style={{ fontWeight: 500, color: '#374151' }}>{a.performed_by_name ?? '—'}</TD>
                          <TD style={{ color: '#6b7280', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={a.note}>
                            {a.note || <span style={{ color: '#d1d5db' }}>—</span>}
                          </TD>
                        </TR>
                      )
                    })}
                  </Table>

                  {/* Pagination */}
                  {auditTotal > AUDIT_PAGE_SIZE && (
                    <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginTop:'1rem', fontSize:13 }}>
                      <div style={{ color:'#6b7280' }}>
                        Showing {((auditPage-1)*AUDIT_PAGE_SIZE)+1}–{Math.min(auditPage*AUDIT_PAGE_SIZE, auditTotal)} of {auditTotal}
                      </div>
                      <div style={{ display:'flex', gap:6 }}>
                        <Btn size="sm" disabled={auditPage === 1} onClick={() => setAuditPage(p => p-1)}>‹ Previous</Btn>
                        {Array.from({ length: Math.ceil(auditTotal/AUDIT_PAGE_SIZE) }, (_,i) => i+1)
                          .filter(p => p === 1 || p === Math.ceil(auditTotal/AUDIT_PAGE_SIZE) || Math.abs(p-auditPage) <= 1)
                          .reduce((acc, p, i, arr) => {
                            if (i > 0 && p - arr[i-1] > 1) acc.push('...')
                            acc.push(p)
                            return acc
                          }, [])
                          .map((p, i) => p === '...'
                            ? <span key={i} style={{ padding:'0 4px', color:'#9ca3af' }}>…</span>
                            : <Btn key={p} size="sm" onClick={() => setAuditPage(p)}
                                style={{ background: p===auditPage?'#1D9E75':'transparent', color: p===auditPage?'#fff':'inherit', borderColor: p===auditPage?'#1D9E75':'#e5e7eb' }}>
                                {p}
                              </Btn>
                          )
                        }
                        <Btn size="sm" disabled={auditPage >= Math.ceil(auditTotal/AUDIT_PAGE_SIZE)} onClick={() => setAuditPage(p => p+1)}>Next ›</Btn>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {tab === 'public-holidays' && (
            <div>
              <div style={{ display:'flex', alignItems:'flex-start', justifyContent:'space-between', marginBottom:'1.25rem' }}>
                <div>
                  <div style={{ fontSize:15, fontWeight:500 }}>Public holidays</div>
                  <div style={{ fontSize:13, color:'#6b7280', marginTop:2 }}>
                    Import UK bank holidays from gov.uk. These are excluded from leave day calculations.
                  </div>
                </div>
              </div>

              {/* Import controls */}
              <div style={{ border:'0.5px solid #e5e7eb', borderRadius:10, padding:'1.25rem', background:'#fafafa', marginBottom:'1.25rem' }}>
                <div style={{ fontSize:13, fontWeight:500, marginBottom:'0.75rem' }}>Import from gov.uk</div>
                <div style={{ display:'flex', gap:10, flexWrap:'wrap', alignItems:'flex-end', marginBottom:'0.75rem' }}>
                  <div>
                    <label style={{ display:'block', fontSize:11, color:'#6b7280', marginBottom:4 }}>Year</label>
                    <select value={phYear} onChange={e => setPhYear(+e.target.value)} style={{ ...selectStyle, width:100 }}>
                      {[currentYear-1, currentYear, currentYear+1, currentYear+2].map(y =>
                        <option key={y} value={y}>{y}</option>
                      )}
                    </select>
                  </div>
                  <div>
                    <label style={{ display:'block', fontSize:11, color:'#6b7280', marginBottom:4 }}>Region</label>
                    <select value={phRegion} onChange={e => setPhRegion(e.target.value)} style={{ ...selectStyle, width:200 }}>
                      <option value="england-and-wales">England &amp; Wales</option>
                      <option value="scotland">Scotland</option>
                      <option value="northern-ireland">Northern Ireland</option>
                    </select>
                  </div>
                  <Btn variant="primary" size="sm" onClick={fetchFromGovUK} disabled={phImporting}>
                    {phImporting && !phApiHolidays.length ? 'Fetching…' : 'Fetch from gov.uk'}
                  </Btn>
                </div>

                {/* Preview fetched holidays before saving */}
                {phApiHolidays.length > 0 && (
                  <div>
                    <div style={{ fontSize:12, color:'#6b7280', marginBottom:'0.5rem' }}>
                      {phApiHolidays.length} holidays found — review then import:
                    </div>
                    <div style={{ display:'flex', flexWrap:'wrap', gap:6, marginBottom:'0.75rem' }}>
                      {phApiHolidays.map(h => (
                        <span key={h.date} style={{ fontSize:11, padding:'3px 10px', borderRadius:12, background:'#E6F1FB', color:'#185FA5', border:'0.5px solid #bfdbfe' }}>
                          {new Date(h.date + 'T00:00:00').toLocaleDateString('en-GB', { day:'numeric', month:'short' })} — {h.name}
                        </span>
                      ))}
                    </div>
                    <div style={{ display:'flex', gap:8 }}>
                      <Btn variant="primary" size="sm" onClick={importHolidays} disabled={phImporting}>
                        {phImporting ? 'Importing…' : `Import ${phApiHolidays.length} holidays`}
                      </Btn>
                      <Btn size="sm" onClick={() => setPhApiHolidays([])}>Discard</Btn>
                    </div>
                  </div>
                )}
              </div>

              {/* Saved holidays */}
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:'0.5rem' }}>
                <div style={{ fontSize:13, fontWeight:500 }}>
                  Saved holidays ({publicHolidays.filter(h => new Date(h.date).getFullYear() === phYear && h.region === phRegion).length} for {phYear})
                </div>
              </div>
              {phLoading ? (
                <div style={{ color:'#9ca3af', fontSize:13, padding:'1.5rem', textAlign:'center' }}>Loading…</div>
              ) : (
                <Table headers={['Date','Name','Region','Notes','Actions']} empty={`No public holidays saved for ${phYear}. Use the import tool above.`}>
                  {publicHolidays
                    .filter(h => new Date(h.date + 'T00:00:00').getFullYear() === phYear && h.region === phRegion)
                    .map(h => (
                    <TR key={h.id}>
                      <TD style={{ whiteSpace:'nowrap', fontWeight:500 }}>
                        {new Date(h.date + 'T00:00:00').toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short', year:'numeric' })}
                      </TD>
                      <TD>
                        <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                          {h.bunting && <span title="Bunting day" style={{ fontSize:14 }}>🎉</span>}
                          {h.name}
                        </div>
                      </TD>
                      <TD>
                        <span style={{ fontSize:11, padding:'2px 8px', borderRadius:12, background:'#f3f4f6', color:'#6b7280' }}>
                          {h.region === 'england-and-wales' ? 'England & Wales' : h.region === 'scotland' ? 'Scotland' : 'N. Ireland'}
                        </span>
                      </TD>
                      <TD style={{ color:'#9ca3af', fontSize:12 }}>{h.notes || '—'}</TD>
                      <TD>
                        <Btn size="sm" variant="danger" onClick={() => deleteHoliday(h.id)}>Remove</Btn>
                      </TD>
                    </TR>
                  ))}
                </Table>
              )}
            </div>
          )}

          {tab === 'rollover' && (
            <div>
              <div style={{ marginBottom:'1.25rem' }}>
                <div style={{ fontSize:15, fontWeight:500 }}>Rollover rules</div>
                <div style={{ fontSize:13, color:'#6b7280', marginTop:2 }}>
                  Configure how unused annual leave carries over into the new holiday year.
                </div>
              </div>

              {/* Settings card */}
              <div style={{ border:'0.5px solid #e5e7eb', borderRadius:10, padding:'1.25rem', background:'#fafafa', marginBottom:'1.25rem' }}>
                <div style={{ fontSize:13, fontWeight:500, marginBottom:'1rem' }}>Rollover policy</div>

                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:'1rem', padding:'0.75rem', background:'#fff', borderRadius:8, border:'0.5px solid #e5e7eb' }}>
                  <div>
                    <div style={{ fontSize:13, fontWeight:500 }}>Enable rollover</div>
                    <div style={{ fontSize:12, color:'#6b7280', marginTop:2 }}>Allow unused leave to carry over to the next holiday year</div>
                  </div>
                  <Toggle checked={rolloverEnabled} onChange={setRolloverEnabled} />
                </div>

                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12, marginBottom:'1rem', opacity: rolloverEnabled ? 1 : 0.4, pointerEvents: rolloverEnabled ? 'auto' : 'none' }}>
                  <div style={{ background:'#fff', borderRadius:8, border:'0.5px solid #e5e7eb', padding:'1rem' }}>
                    <label style={{ display:'block', fontSize:12, color:'#6b7280', marginBottom:4 }}>Maximum rollover days</label>
                    <input
                      type="number" min="0" max="30" step="0.5"
                      value={rolloverMaxDays}
                      onChange={e => setRolloverMaxDays(e.target.value)}
                      style={{ ...inputStyle, fontSize:15, fontWeight:500, width:80 }}
                    />
                    <div style={{ fontSize:11, color:'#9ca3af', marginTop:6 }}>
                      Max days any employee can carry over. UK statutory guidance is typically 5 days.
                    </div>
                  </div>

                  <div style={{ background:'#fff', borderRadius:8, border:'0.5px solid #e5e7eb', padding:'1rem' }}>
                    <label style={{ display:'block', fontSize:12, color:'#6b7280', marginBottom:4 }}>Expiry (months after new year)</label>
                    <input
                      type="number" min="1" max="12"
                      value={rolloverExpiryMonths}
                      onChange={e => setRolloverExpiryMonths(e.target.value)}
                      style={{ ...inputStyle, fontSize:15, fontWeight:500, width:80 }}
                    />
                    <div style={{ fontSize:11, color:'#9ca3af', marginTop:6 }}>
                      Rolled-over days expire this many months into the new year. e.g. 3 = expires 31 March.
                    </div>
                  </div>
                </div>

                {rolloverEnabled && (
                  <div style={{ fontSize:12, color:'#065f46', background:'#d1fae5', borderRadius:8, padding:'0.6rem 0.85rem', marginBottom:'1rem', border:'0.5px solid #6ee7b7' }}>
                    Current policy: up to <strong>{rolloverMaxDays} days</strong> can be carried over,
                    expiring <strong>{rolloverExpiryMonths} month{+rolloverExpiryMonths!==1?'s':''}</strong> after the new holiday year starts.
                  </div>
                )}

                <div style={{ display:'flex', gap:8 }}>
                  <Btn variant="primary" size="sm" onClick={saveRolloverSettings} disabled={rolloverSaving}>
                    {rolloverSaving ? 'Saving…' : 'Save rollover policy'}
                  </Btn>
                </div>
              </div>

              {/* Run rollover */}
              <div style={{ border:'0.5px solid #e5e7eb', borderRadius:10, padding:'1.25rem', marginBottom:'1.25rem' }}>
                <div style={{ fontSize:13, fontWeight:500, marginBottom:4 }}>Run year-end rollover</div>
                <div style={{ fontSize:12, color:'#6b7280', marginBottom:'1rem' }}>
                  Processes rollover from holiday year <strong>{holidayYearLabel - 1}</strong> → <strong>{holidayYearLabel}</strong> for all employees, for leave types marked rollover-eligible in the Leave types tab.
                  Reads unused days from the year that just ended, caps at your policy, and creates rollover allowance rows for the new year.
                  Safe to re-run — existing rollover rows are skipped.
                </div>
                <div style={{ fontSize:12, color:'#854F0B', background:'#FAEEDA', borderRadius:8, padding:'0.6rem 0.85rem', marginBottom:'1rem', border:'0.5px solid #fcd34d' }}>
                  ⚠ Run this on or after the last day of your holiday year, before seeding the new year's allowances.
                  Rolled-over days will expire {rolloverExpiryMonths} month{+rolloverExpiryMonths!==1?'s':''} after the new holiday year starts.
                </div>
                <Btn variant="primary" size="sm" onClick={previewRollover} disabled={rolloverRunning || !rolloverEnabled}>
                  {rolloverRunning ? 'Processing…' : `Process year-end rollover`}
                </Btn>
              </div>

              {/* Rollover preview results */}
              {rolloverPreview && (
                <div>
                  <div style={{ fontSize:13, fontWeight:500, marginBottom:'0.75rem' }}>
                    Rollover results — {rolloverPreview.filter(r=>!r.skipped).length} rows created, {rolloverPreview.filter(r=>r.skipped).length} skipped
                  </div>
                  <Table headers={['Employee','Leave type','Unused','Rolled over','Expiry','Status']} empty="No results">
                    {rolloverPreview.map((r, i) => (
                      <TR key={i}>
                        <TD style={{ fontWeight:500 }}>{r.user_name}</TD>
                        <TD>{r.leave_type_name}</TD>
                        <TD>{r.unused_days}d</TD>
                        <TD><strong style={{ color: r.skipped ? '#9ca3af' : '#0F6E56' }}>{r.rolled_days}d</strong></TD>
                        <TD style={{ fontSize:12, color:'#6b7280' }}>
                          {r.expiry_date ? new Date(r.expiry_date).toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' }) : '—'}
                        </TD>
                        <TD>
                          {r.skipped
                            ? <Badge variant="gray">{r.skip_reason}</Badge>
                            : <Badge variant="green">Created</Badge>}
                        </TD>
                      </TR>
                    ))}
                  </Table>
                </div>
              )}
            </div>
          )}

          {tab === 'rollover-balances' && (
            <div>
              <div style={{ marginBottom: '1.25rem' }}>
                <div style={{ fontSize: 15, fontWeight: 500 }}>Rollover balances</div>
                <div style={{ fontSize: 13, color: '#6b7280', marginTop: 2 }}>
                  Carried-over days from previous holiday years — how many remain and when they expire
                </div>
              </div>

              {/* Year selector for rollover */}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: '1.25rem' }}>
                <span style={{ fontSize: 13, color: '#6b7280' }}>Rolled from holiday year:</span>
                <select
                  value={alYear}
                  onChange={e => setAlYear(+e.target.value)}
                  style={{ fontSize: 13, padding: '0.4rem 0.65rem', border: '0.5px solid #e5e7eb', borderRadius: 8, fontFamily: 'inherit' }}
                >
                  {[holidayYearLabel - 2, holidayYearLabel - 1, holidayYearLabel].map(y => (
                    <option key={y} value={y}>Holiday year {y}</option>
                  ))}
                </select>
              </div>

              {(() => {
                // Get rollover rows for the selected year (stored as year+1 with notes)
                const rolloverRows = allowances.filter(a =>
                  a.notes && a.notes.includes(`Rollover from ${alYear}`)
                )

                if (rolloverRows.length === 0) {
                  return (
                    <div style={{ padding: '3rem', textAlign: 'center', color: '#9ca3af', fontSize: 13, border: '0.5px dashed #e5e7eb', borderRadius: 8 }}>
                      No rollover days found for holiday year {alYear}.
                      Run the year-end rollover from the Rollover rules tab first.
                    </div>
                  )
                }

                // Group by employee
                const byEmployee = {}
                rolloverRows.forEach(a => {
                  if (!byEmployee[a.full_name]) byEmployee[a.full_name] = { name: a.full_name, role: a.role, rows: [] }
                  byEmployee[a.full_name].rows.push(a)
                })

                const expiryDate   = rolloverRows[0]?.expiry_date
                const isExpired    = expiryDate && new Date(expiryDate) < new Date()
                const totalPeople  = Object.keys(byEmployee).length
                const totalDays    = rolloverRows.reduce((s, r) => s + Number(r.total_days), 0)
                const remainDays   = rolloverRows.reduce((s, r) => s + Number(r.remaining_days), 0)

                return (
                  <>
                    {/* Summary stats */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10, marginBottom: '1.25rem' }}>
                      {[
                        { label: 'Employees with rollover', val: totalPeople },
                        { label: 'Total days rolled over',  val: totalDays },
                        { label: 'Days remaining',          val: remainDays, warn: remainDays > 0 && !isExpired },
                        { label: 'Expiry date',             val: expiryDate ? new Date(expiryDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—', expired: isExpired },
                      ].map(s => (
                        <div key={s.label} style={{ background: s.expired ? '#FEF2F2' : '#f9fafb', borderRadius: 8, padding: '0.9rem 1rem', border: `0.5px solid ${s.expired ? '#fca5a5' : '#e5e7eb'}` }}>
                          <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 4 }}>{s.label}</div>
                          <div style={{ fontSize: 18, fontWeight: 500, color: s.expired ? '#991b1b' : s.warn ? '#1e40af' : '#111' }}>{s.val}</div>
                          {s.expired && <div style={{ fontSize: 10, color: '#991b1b', marginTop: 2 }}>⚠ These days have expired</div>}
                        </div>
                      ))}
                    </div>

                    {isExpired && (
                      <div style={{ fontSize: 12, color: '#991b1b', background: '#FEF2F2', borderRadius: 8, padding: '0.65rem 0.85rem', marginBottom: '1rem', border: '0.5px solid #fca5a5' }}>
                        ⚠ These rollover days expired on {new Date(expiryDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}. Any remaining days can no longer be used.
                        Run <strong>Admin → Rollover rules → expire_rolled_over_days()</strong> to zero them out.
                      </div>
                    )}

                    {/* Per-employee breakdown */}
                    <Table headers={['Employee', 'Leave type', 'Rolled over', 'Used', 'Remaining', 'Expiry', 'Status']} empty="No rollover rows">
                      {rolloverRows.map(a => {
                        const expired = a.expiry_date && new Date(a.expiry_date) < new Date()
                        return (
                          <TR key={a.id}>
                            <TD>
                              <div style={{ fontWeight: 500 }}>{a.full_name}</div>
                              <div style={{ fontSize: 11, color: '#9ca3af' }}>{a.role}</div>
                            </TD>
                            <TD><Swatch color={a.color} />{a.leave_type}</TD>
                            <TD>{a.total_days} days</TD>
                            <TD><ProgressBar used={a.used_days} total={a.total_days} /></TD>
                            <TD>
                              <strong style={{ color: expired ? '#991b1b' : a.remaining_days === 0 ? '#9ca3af' : '#1e40af' }}>
                                {a.remaining_days} days
                              </strong>
                            </TD>
                            <TD style={{ fontSize: 12, color: expired ? '#991b1b' : '#6b7280', whiteSpace: 'nowrap' }}>
                              {a.expiry_date ? new Date(a.expiry_date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}
                            </TD>
                            <TD>
                              <Badge variant={expired ? 'red' : a.remaining_days === 0 ? 'gray' : 'blue'}>
                                {expired ? 'Expired' : a.remaining_days === 0 ? 'All used' : 'Active'}
                              </Badge>
                            </TD>
                          </TR>
                        )
                      })}
                    </Table>
                  </>
                )
              })()}
            </div>
          )}

          {tab === 'ai-review' && (
            <AIReviewTab requests={requests} employees={employees} />
          )}

          {tab === 'overview' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '1.25rem' }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 500 }}>Overview</div>
                  <div style={{ fontSize: 13, color: '#6b7280', marginTop: 2 }}>Leave system at a glance</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <select
                    value={seedYear}
                    onChange={e => setSeedYear(+e.target.value)}
                    style={{ fontSize: 13, padding: '0.4rem 0.65rem', border: '0.5px solid #e5e7eb', borderRadius: 8, fontFamily: 'inherit' }}
                  >
                    {[holidayYearLabel - 1, holidayYearLabel, holidayYearLabel + 1, holidayYearLabel + 2].map(y => (
                      <option key={y} value={y}>Holiday year {y}</option>
                    ))}
                  </select>
                  <Btn variant="primary" size="sm" onClick={seedAllowances} disabled={seedLoading}>
                    {seedLoading ? 'Seeding…' : `Seed ${seedYear} allowances`}
                  </Btn>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10, marginBottom: '1.25rem' }}>
                {[
                  { label: 'Leave types',       val: leaveTypes.length,                                            sub: 'Active' },
                  { label: 'Entitlement rules',  val: entitlements.length,                                          sub: 'Across all types' },
                  { label: 'Allowances seeded',  val: allowances.filter(a => a.year === holidayYearLabel).length,   sub: `Holiday year ${holidayYearLabel}` },
                ].map(s => (
                  <div key={s.label} style={{ background: '#f9fafb', borderRadius: 8, padding: '0.9rem 1rem' }}>
                    <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 4 }}>{s.label}</div>
                    <div style={{ fontSize: 22, fontWeight: 500 }}>{s.val}</div>
                    <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 2 }}>{s.sub}</div>
                  </div>
                ))}
              </div>

              <Table headers={['Type', 'Default days', 'Approval', 'Status']} empty="No leave types configured">
                {leaveTypes.map(lt => {
                  return (
                    <TR key={lt.id}>
                      <TD><Swatch color={lt.color} />{lt.name}</TD>
                      <TD>{lt.max_days_per_year != null ? `${lt.max_days_per_year} days` : <Badge variant="amber">No default</Badge>}</TD>
                      <TD><Badge variant={lt.requires_approval ? 'blue' : 'gray'}>{lt.requires_approval ? 'Yes' : 'No'}</Badge></TD>
                      <TD><Badge variant="green">Active</Badge></TD>
                    </TR>
                  )
                })}
              </Table>

              {/* ── Holiday year settings ── */}
              <div style={{
                marginTop: '1.5rem',
                border: '0.5px solid #e5e7eb', borderRadius: 10,
                padding: '1.25rem', background: '#fafafa',
              }}>
                <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 4 }}>Holiday year settings</div>
                <div style={{ fontSize: 12, color: '#6b7280', marginBottom: '1rem' }}>
                  Set when the holiday year starts. This affects how allowances and balances are calculated.
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, color: '#6b7280', marginBottom: 4 }}>Start month</label>
                    <select
                      value={holidayYearStart.split('-')[0]}
                      onChange={e => {
                        const month = e.target.value
                        const currentDay = parseInt(holidayYearStart.split('-')[1] ?? '1')
                        const maxDays = new Date(2000, parseInt(month), 0).getDate()
                        const day = String(Math.min(currentDay, maxDays)).padStart(2, '0')
                        saveHolidayYearStart(`${month}-${day}`)
                      }}
                      style={{ ...selectStyle, width: 160 }}
                    >
                      {[
                        ['01','January'],['02','February'],['03','March'],['04','April'],
                        ['05','May'],['06','June'],['07','July'],['08','August'],
                        ['09','September'],['10','October'],['11','November'],['12','December'],
                      ].map(([val, label]) => (
                        <option key={val} value={val}>{label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, color: '#6b7280', marginBottom: 4 }}>Start day</label>
                    <select
                      value={holidayYearStart.split('-')[1] ?? '01'}
                      onChange={e => {
                        const month = holidayYearStart.split('-')[0]
                        saveHolidayYearStart(`${month}-${e.target.value}`)
                      }}
                      style={{ ...selectStyle, width: 100 }}
                    >
                      {(() => {
                        const month = parseInt(holidayYearStart.split('-')[0] ?? '1')
                        // Use year 2000 (leap year) to get correct Feb days
                        const daysInMonth = new Date(2000, month, 0).getDate()
                        return Array.from({ length: daysInMonth }, (_, i) =>
                          String(i + 1).padStart(2, '0')
                        ).map(d => (
                          <option key={d} value={d}>{parseInt(d)}</option>
                        ))
                      })()}
                    </select>
                  </div>
                  <div style={{ fontSize: 12, color: '#6b7280', paddingBottom: 6 }}>
                    {holidayYearSaving ? 'Saving…' : (
                      <>Current: <strong>
                        {new Date(`2000-${holidayYearStart}`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}
                      </strong> each year</>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'leave-types' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '1.25rem' }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 500 }}>Leave types</div>
                  <div style={{ fontSize: 13, color: '#6b7280', marginTop: 2 }}>Configure what kinds of leave employees can request</div>
                </div>
                <Btn variant="primary" size="sm" onClick={() => {
                  setLtEditing(null)
                  setLtForm({ name: '', days: '', color: '#4CAF50', approval: true, rollover: false })
                  setLtModal(true)
                }}>+ Add type</Btn>
              </div>

              <Table headers={['Name', 'Colour', 'Days/yr', 'Requires approval', 'Rollover', 'Actions']} empty="No leave types yet">
                {leaveTypes.map(lt => (
                  <TR key={lt.id}>
                    <TD><span style={{ fontWeight: 500 }}>{lt.name}</span></TD>
                    <TD>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Swatch color={lt.color} />
                        <span style={{ fontSize: 12, color: '#6b7280' }}>{lt.color}</span>
                      </div>
                    </TD>
                    <TD>{lt.max_days_per_year ?? '—'}</TD>
                    <TD>
                      <Toggle checked={lt.requires_approval} onChange={async (val) => {
                        setLeaveTypes(prev => prev.map(l => l.id === lt.id ? { ...l, requires_approval: val } : l))
                        const { error } = await supabase
                          .from('leave_types')
                          .update({ requires_approval: val })
                          .eq('id', lt.id)
                        if (error) {
                          showToast(error.message, 'error')
                          setLeaveTypes(prev => prev.map(l => l.id === lt.id ? { ...l, requires_approval: !val } : l))
                        }
                      }} />
                    </TD>
                    <TD>
                      <Toggle checked={lt.rollover_eligible} onChange={async (val) => {
                        setLeaveTypes(prev => prev.map(l => l.id === lt.id ? { ...l, rollover_eligible: val } : l))
                        const { error } = await supabase
                          .from('leave_types')
                          .update({ rollover_eligible: val })
                          .eq('id', lt.id)
                        if (error) {
                          showToast(error.message, 'error')
                          setLeaveTypes(prev => prev.map(l => l.id === lt.id ? { ...l, rollover_eligible: !val } : l))
                        } else {
                          showToast(
                            val
                              ? `Unused ${lt.name} days will now roll over at year-end.`
                              : `${lt.name} will no longer roll over. Existing rollover balances for this type are not affected automatically — see the Rollover rules tab.`,
                            'success'
                          )
                        }
                      }} />
                    </TD>
                    <TD>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <Btn size="sm" onClick={() => {
                          setLtEditing(lt.id)
                          setLtForm({ name: lt.name, days: lt.max_days_per_year ?? '', color: lt.color, approval: lt.requires_approval, rollover: lt.rollover_eligible })
                          setLtModal(true)
                        }}>Edit</Btn>
                        <Btn size="sm" variant="danger" onClick={() => deleteLeaveType(lt.id)}>Delete</Btn>
                      </div>
                    </TD>
                  </TR>
                ))}
              </Table>
              <p style={{ fontSize: 12, color: '#9ca3af', marginTop: '0.75rem' }}>
                Days / year is the company-wide default for each type. It's the value used when allowances are seeded; change it here and you'll be offered to update people's existing allowances.
              </p>
            </div>
          )}

          {tab === 'entitlements' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '1rem' }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 500 }}>Entitlements</div>
                  <div style={{ fontSize: 13, color: '#6b7280', marginTop: 2 }}>Default days granted per leave type, with optional role overrides</div>
                </div>
                <Btn variant="primary" size="sm" onClick={() => {
                  setEntForm({ typeId: leaveTypes[0]?.id ?? '', role: 'employee', days: '' })
                  setEntModal(true)
                }}>+ Add rule</Btn>
              </div>

              <div style={{ fontSize: 12, color: '#6b7280', background: '#f9fafb', borderRadius: 8, padding: '0.6rem 0.85rem', marginBottom: '1rem', border: '0.5px solid #e5e7eb' }}>
                Role-specific rules override company-wide defaults. The <strong>Everyone</strong> default comes from the leave type's days / year. Change it on the Leave types tab.
              </div>

              <Table headers={['Leave type', 'Applies to', 'Days', 'Actions']} empty="No entitlement rules yet">
                {entitlements.map(e => (
                  <TR key={e.id}>
                    <TD>
                      <Swatch color={e.leave_types?.color} />
                      {e.leave_types?.name}
                    </TD>
                    <TD>
                      {e.role
                        ? <span style={{ display: 'inline-flex', alignItems: 'center', padding: '3px 8px', borderRadius: 12, fontSize: 11, border: '0.5px solid #e5e7eb', background: '#f9fafb', color: '#6b7280' }}>{e.role}</span>
                        : <Badge variant="gray">Everyone</Badge>}
                    </TD>
                    <TD><strong>{e.default_days}</strong> days</TD>
                    <TD>
                      {e.role
                        ? <Btn size="sm" variant="danger" onClick={() => deleteEntitlement(e.id)}>Remove</Btn>
                        : <Btn size="sm" onClick={() => setTab('leave-types')}>Edit on Leave types</Btn>}
                    </TD>
                  </TR>
                ))}
              </Table>
            </div>
          )}

          {tab === 'allowances' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '1.25rem' }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 500 }}>Allowances</div>
                  <div style={{ fontSize: 13, color: '#6b7280', marginTop: 2 }}>Per-person leave balance for the selected year</div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <div style={{ position:'relative' }}>
                    <input
                      value={alSearch}
                      onChange={e => setAlSearch(e.target.value)}
                      placeholder="Search employee…"
                      style={{ ...selectStyle, width: 180, padding:'0.4rem 1.6rem 0.4rem 0.65rem' }}
                    />
                    {alSearch && (
                      <button
                        onClick={() => setAlSearch('')}
                        title="Clear search"
                        style={{ position:'absolute', right:6, top:'50%', transform:'translateY(-50%)', border:'none', background:'transparent', cursor:'pointer', color:'#9ca3af', fontSize:14, lineHeight:1, padding:0 }}
                      >×</button>
                    )}
                  </div>
                  <select value={alYear} onChange={e => setAlYear(+e.target.value)} style={{ ...selectStyle, width: 'auto', padding: '0.4rem 0.65rem' }}>
                    {[holidayYearLabel - 1, holidayYearLabel, holidayYearLabel + 1].map(y => <option key={y} value={y}>Holiday year {y}</option>)}
                  </select>
                  <Btn variant="primary" size="sm" onClick={() => {
                    setAlEditing(null)
                    setAlForm({ userId: employees[0]?.id ?? '', typeId: leaveTypes[0]?.id ?? '', year: alYear, total: '' })
                    setAlModal(true)
                  }}>+ Add allowance</Btn>
                </div>
              </div>

              <Table headers={['Employee', 'Leave type', 'Total', 'Used', 'Remaining', 'Actions']} empty={alSearch.trim() ? `No allowances match "${alSearch.trim()}" for holiday year ${alYear}.` : `No allowances seeded for holiday year ${alYear}. Use Admin → Overview → Seed allowances.`}>
                {allowances.filter(a => {
                  if (a.year !== alYear || (a.notes && a.notes.includes('Rollover from'))) return false
                  const term = alSearch.trim().toLowerCase()
                  if (!term) return true
                  return (a.full_name || '').toLowerCase().includes(term) || (a.email || '').toLowerCase().includes(term)
                }).map(a => {
                  // Rollover rows for the same person/type/year (system-managed).
                  const rollovers = allowances.filter(r =>
                    r.user_id === a.user_id && r.leave_type_id === a.leave_type_id &&
                    r.year === a.year && r.notes && r.notes.includes('Rollover from'))
                  return (
                  <TR key={a.id}>
                    <TD>
                      <div style={{ fontWeight: 500 }}>{a.full_name}</div>
                      <div style={{ fontSize: 11, color: '#9ca3af' }}>{a.role}</div>
                    </TD>
                    <TD><Swatch color={a.color} />{a.leave_type}</TD>
                    <TD>
                      {a.total_days} days
                      {(() => {
                        const ex = extrasFor(a.user_id, a.leave_type_id, a.year)
                        if (!ex.length) return null
                        const sum = ex.reduce((n, x) => n + +x.days, 0)
                        return <div style={{ fontSize: 11, color: '#9ca3af' }}>{a.total_days - sum} {sum > 0 ? '+' : '−'} {Math.abs(sum)} extra</div>
                      })()}
                    </TD>
                    <TD><ProgressBar used={a.used_days} total={a.total_days} /></TD>
                    <TD>
                      <strong style={{ color: a.remaining_days < 3 ? '#991b1b' : '#111' }}>
                        {a.remaining_days} days
                      </strong>
                    </TD>
                    <TD>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <Btn size="sm" onClick={() => openAdjust(a)}>Adjust</Btn>
                        {rollovers.length > 0 && (
                          <Btn size="sm" onClick={() => setRolloverModal(a)}>↩ Rollover</Btn>
                        )}
                        <Btn size="sm" variant="danger" onClick={async () => {
                          const { error } = await supabase.from('leave_allowances').delete().eq('id', a.id)
                          if (error) { showToast(error.message, 'error'); return }
                          showToast('Allowance removed')
                          await loadAllowances(alYear)
                        }}>Remove</Btn>
                      </div>
                    </TD>
                  </TR>
                  )
                })}
              </Table>
            </div>
          )}

        </main>
      </div>

      <Modal open={ltModal} onClose={() => setLtModal(false)} title={ltEditing ? 'Edit leave type' : 'Add leave type'}>
        <Field label="Name">
          <input style={inputStyle} value={ltForm.name} onChange={e => setLtForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Paternity Leave" />
        </Field>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label="Days / year (default allowance)">
            <input style={inputStyle} type="number" min="0" value={ltForm.days} onChange={e => setLtForm(f => ({ ...f, days: e.target.value }))} placeholder="e.g. 25" />
          </Field>
          <Field label="Colour">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="color" value={ltForm.color} onChange={e => setLtForm(f => ({ ...f, color: e.target.value }))}
                style={{ width: 32, height: 32, borderRadius: 6, border: '0.5px solid #d1d5db', cursor: 'pointer', padding: 0 }} />
              <span style={{ fontSize: 12, color: '#6b7280' }}>{ltForm.color}</span>
            </div>
          </Field>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem' }}>
          <label style={{ fontSize: 13 }}>Requires approval</label>
          <Toggle checked={ltForm.approval} onChange={val => setLtForm(f => ({ ...f, approval: val }))} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem' }}>
          <label style={{ fontSize: 13 }}>Unused days roll over at year-end</label>
          <Toggle checked={ltForm.rollover} onChange={val => setLtForm(f => ({ ...f, rollover: val }))} />
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '0.5px solid #e5e7eb', paddingTop: '1rem' }}>
          <Btn size="sm" onClick={() => setLtModal(false)}>Cancel</Btn>
          <Btn size="sm" variant="primary" onClick={saveLeaveType}>Save type</Btn>
        </div>
      </Modal>

      <Modal open={!!syncPrompt} onClose={() => !syncBusy && setSyncPrompt(null)} title="Update existing allowances?">
        {syncPrompt && (() => {
          const toUpdate = syncPrompt.rows.filter(r => r.status === 'update')
          const overused = syncPrompt.rows.filter(r => r.status === 'overused')
          const custom   = syncPrompt.rows.filter(r => r.status === 'custom')
          const listStyle = { fontSize: 12, color: '#6b7280', margin: '0.35rem 0 0.85rem', paddingLeft: '1.1rem', maxHeight: 120, overflowY: 'auto' }
          return (
            <div style={{ fontSize: 13 }}>
              <p style={{ marginBottom: '0.85rem' }}>
                {syncPrompt.typeName} is now <strong>{syncPrompt.newDays} days</strong> (was {syncPrompt.oldDays}).
                New allowances will use {syncPrompt.newDays}.
              </p>
              {toUpdate.length > 0 && (
                <p style={{ marginBottom: '0.85rem' }}>
                  <strong>{toUpdate.length}</strong> {toUpdate.length === 1 ? 'person has' : 'people have'} {syncPrompt.oldDays} days
                  from holiday year {holidayYearLabel} onwards. Update them to {syncPrompt.newDays}? Any extra days they've been given stay on top, days already used stay counted, and each change is recorded in the audit log.
                </p>
              )}
              {overused.length > 0 && (
                <>
                  <div style={{ color: '#991b1b' }}>Won't be changed. They've already used more than {syncPrompt.newDays} days:</div>
                  <ul style={listStyle}>
                    {overused.map(r => <li key={r.user_id + r.year}>{r.full_name}: {r.used_days} used ({r.year})</li>)}
                  </ul>
                </>
              )}
              {custom.length > 0 && (
                <>
                  <div>Won't be changed. They have a custom base (e.g. part-time):</div>
                  <ul style={listStyle}>
                    {custom.map(r => <li key={r.user_id + r.year}>{r.full_name}: base {r.base_days} days ({r.year})</li>)}
                  </ul>
                </>
              )}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '0.5px solid #e5e7eb', paddingTop: '1rem' }}>
                <Btn size="sm" disabled={syncBusy} onClick={() => setSyncPrompt(null)}>{toUpdate.length ? 'Not now' : 'Close'}</Btn>
                {toUpdate.length > 0 && (
                  <Btn size="sm" variant="primary" disabled={syncBusy} onClick={applyAllowanceSync}>
                    {syncBusy ? 'Updating…' : `Update ${toUpdate.length}`}
                  </Btn>
                )}
              </div>
            </div>
          )
        })()}
      </Modal>

      <Modal open={entModal} onClose={() => setEntModal(false)} title="Add entitlement rule">
        <Field label="Leave type">
          <select style={selectStyle} value={entForm.typeId} onChange={e => setEntForm(f => ({ ...f, typeId: e.target.value }))}>
            {leaveTypes.map(lt => <option key={lt.id} value={lt.id}>{lt.name}</option>)}
          </select>
        </Field>
        <Field label="Applies to">
          <select style={selectStyle} value={entForm.role} onChange={e => setEntForm(f => ({ ...f, role: e.target.value }))}>
            <option value="employee">Employees only</option>
            <option value="manager">Managers only</option>
            <option value="admin">Admins only</option>
          </select>
        </Field>
        <Field label="Days">
          <input style={inputStyle} type="number" min="0" step="0.5" value={entForm.days} onChange={e => setEntForm(f => ({ ...f, days: e.target.value }))} placeholder="e.g. 25" />
        </Field>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '0.5px solid #e5e7eb', paddingTop: '1rem' }}>
          <Btn size="sm" onClick={() => setEntModal(false)}>Cancel</Btn>
          <Btn size="sm" variant="primary" onClick={saveEntitlement}>Save rule</Btn>
        </div>
      </Modal>

      <Modal open={alModal} onClose={() => setAlModal(false)} title="Add allowance">
        <Field label="Employee">
          <select style={selectStyle} value={alForm.userId} onChange={e => setAlForm(f => ({ ...f, userId: e.target.value }))}>
            {employees.map(e => <option key={e.id} value={e.id}>{e.full_name}</option>)}
          </select>
        </Field>
        <Field label="Leave type">
          <select style={selectStyle} value={alForm.typeId} onChange={e => setAlForm(f => ({ ...f, typeId: e.target.value }))}>
            {leaveTypes.map(lt => <option key={lt.id} value={lt.id}>{lt.name}</option>)}
          </select>
        </Field>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label="Year">
            <input style={inputStyle} type="number" min="2020" max="2030" value={alForm.year} onChange={e => setAlForm(f => ({ ...f, year: +e.target.value }))} />
          </Field>
          <Field label="Base days">
            <input style={inputStyle} type="number" min="0" step="0.5" value={alForm.total} onChange={e => setAlForm(f => ({ ...f, total: e.target.value }))} />
          </Field>
        </div>
        <p style={{ fontSize: 12, color: '#6b7280', margin: '0 0 0.85rem' }}>
          Normally the leave type's days / year. For extra days, add the allowance and then use Adjust.
        </p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '0.5px solid #e5e7eb', paddingTop: '1rem' }}>
          <Btn size="sm" onClick={() => setAlModal(false)}>Cancel</Btn>
          <Btn size="sm" variant="primary" onClick={saveAllowance}>Save allowance</Btn>
        </div>
      </Modal>

      {/* ── Adjust one person's allowance: base + extras ── */}
      <Modal open={!!adjustTarget} onClose={() => !adjustBusy && setAdjustTarget(null)} title="Adjust allowance">
        {adjustTarget && (() => {
          // Re-read the row after each change so totals stay current.
          const a = allowances.find(r => r.id === adjustTarget.id) ?? adjustTarget
          const ex = extrasFor(a.user_id, a.leave_type_id, a.year)
          const extraTotal = ex.reduce((n, x) => n + +x.days, 0)
          const base = +a.total_days - extraTotal
          const def = defaultDaysFor(a.role, a.leave_type_id)
          const sectionLabel = { fontSize: 12, color: '#6b7280', marginBottom: 6 }
          return (
            <div style={{ fontSize: 13 }}>
              <div style={{ marginBottom: '1rem' }}>
                <strong>{a.full_name}</strong> · <Swatch color={a.color} />{a.leave_type} · Holiday year {a.year}
                <div style={{ fontSize: 12, color: '#6b7280', marginTop: 4 }}>
                  Total <strong style={{ color: '#111' }}>{a.total_days} days</strong>
                  {' '}= {base} base{extraTotal !== 0 && ` ${extraTotal > 0 ? '+' : '−'} ${Math.abs(extraTotal)} extra`} · {a.used_days} used
                </div>
              </div>

              <div style={sectionLabel}>Extra days</div>
              {ex.length === 0
                ? <div style={{ fontSize: 12, color: '#9ca3af', marginBottom: '0.75rem' }}>None</div>
                : (
                  <div style={{ marginBottom: '0.75rem' }}>
                    {ex.map(x => (
                      <div key={x.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '0.35rem 0', borderBottom: '0.5px solid #f3f4f6' }}>
                        <div>
                          <strong>{x.days > 0 ? '+' : ''}{x.days}</strong> · {x.reason}
                          <div style={{ fontSize: 11, color: '#9ca3af' }}>
                            {x.to_year == null ? `Every year from ${x.from_year}` : x.from_year === x.to_year ? `${x.from_year} only` : `${x.from_year}–${x.to_year}`}
                          </div>
                        </div>
                        <Btn size="sm" variant="danger" disabled={adjustBusy} onClick={() => removeExtra(x)}>
                          {x.from_year < a.year ? `Stop from ${a.year}` : 'Remove'}
                        </Btn>
                      </div>
                    ))}
                  </div>
                )}

              <div style={{ display: 'grid', gridTemplateColumns: '80px 1fr', gap: 8 }}>
                <input style={inputStyle} type="number" step="0.5" placeholder="+2" value={extraForm.days}
                  onChange={e => setExtraForm(f => ({ ...f, days: e.target.value }))} />
                <input style={inputStyle} placeholder="Reason, e.g. Long service" value={extraForm.reason}
                  onChange={e => setExtraForm(f => ({ ...f, reason: e.target.value }))} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, margin: '0.5rem 0 1.25rem' }}>
                <select style={{ ...selectStyle, width: 'auto' }} value={extraForm.recurring ? 'y' : 'n'}
                  onChange={e => setExtraForm(f => ({ ...f, recurring: e.target.value === 'y' }))}>
                  <option value="n">{a.year} only</option>
                  <option value="y">Every year from {a.year}</option>
                </select>
                <Btn size="sm" variant="primary" disabled={adjustBusy || !extraForm.days || +extraForm.days === 0 || !extraForm.reason.trim()} onClick={addExtra}>Add extra days</Btn>
              </div>

              <div style={sectionLabel}>Base days</div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input style={{ ...inputStyle, width: 90 }} type="number" min="0" step="0.5" value={baseForm}
                  onChange={e => setBaseForm(e.target.value)} />
                <Btn size="sm" disabled={adjustBusy || baseForm === '' || +baseForm === base} onClick={saveBase}>Save base</Btn>
              </div>
              <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>
                {def != null && <>Default for this person is {def}. </>}
                Only change the base for part-time or pro-rata. Use extra days for anything granted on top.
                {def != null && base !== def && extraTotal === 0 && <> This base differs from the default. If that's an earlier grant, set the base to {def} and add the difference as extra days with its reason.</>}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', borderTop: '0.5px solid #e5e7eb', paddingTop: '1rem', marginTop: '1rem' }}>
                <Btn size="sm" disabled={adjustBusy} onClick={() => setAdjustTarget(null)}>Done</Btn>
              </div>
            </div>
          )
        })()}
      </Modal>

      {/* ── Rollover detail (admin, read-only) ── */}
      <Modal open={!!rolloverModal} onClose={() => setRolloverModal(null)} title="Rollover balance">
        {rolloverModal && (() => {
          const rows = allowances.filter(r =>
            r.user_id === rolloverModal.user_id && r.leave_type_id === rolloverModal.leave_type_id &&
            r.year === rolloverModal.year && r.notes && r.notes.includes('Rollover from'))
          return (
            <div>
              <div style={{ fontSize: 13, color: '#374151', marginBottom: 12 }}>
                <strong>{rolloverModal.full_name}</strong> · {rolloverModal.leave_type} · holiday year {rolloverModal.year}
              </div>
              {rows.length === 0
                ? <div style={{ color: '#9ca3af', fontSize: 13 }}>No rollover for this holiday year.</div>
                : rows.map(r => {
                    const remaining = r.total_days - r.used_days
                    const expired = r.expiry_date && new Date(r.expiry_date) < new Date()
                    return (
                      <div key={r.id} style={{ border: '0.5px solid #e5e7eb', borderRadius: 10, padding: '0.9rem', marginBottom: 8, background: expired ? '#FFF5F5' : '#f9fafb' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                          <span style={{ fontSize: 12, color: '#6b7280' }}>{r.notes}</span>
                          <span style={{ fontSize: 10, fontWeight: 500, padding: '2px 7px', borderRadius: 10, background: expired ? '#FCEBEB' : '#E6F1FB', color: expired ? '#791F1F' : '#185FA5' }}>
                            {expired ? '⚠ Expired' : '↩ Active'}
                          </span>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, textAlign: 'center' }}>
                          <div><div style={{ fontSize: 20, fontWeight: 600 }}>{r.total_days}</div><div style={{ fontSize: 11, color: '#6b7280' }}>Rollover</div></div>
                          <div><div style={{ fontSize: 20, fontWeight: 600 }}>{r.used_days}</div><div style={{ fontSize: 11, color: '#6b7280' }}>Used</div></div>
                          <div><div style={{ fontSize: 20, fontWeight: 600, color: remaining <= 0 ? '#991b1b' : '#111' }}>{remaining}</div><div style={{ fontSize: 11, color: '#6b7280' }}>Left</div></div>
                        </div>
                        {r.expiry_date && (
                          <div style={{ fontSize: 11, color: expired ? '#991b1b' : '#854F0B', marginTop: 10 }}>
                            {expired ? 'Expired' : 'Expires'} {new Date(r.expiry_date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                          </div>
                        )}
                      </div>
                    )
                  })}
              <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>
                Rollover is system-managed by the year-end run and can't be edited here.
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', borderTop: '0.5px solid #e5e7eb', paddingTop: '1rem', marginTop: 12 }}>
                <Btn size="sm" onClick={() => setRolloverModal(null)}>Close</Btn>
              </div>
            </div>
          )
        })()}
      </Modal>

      {/* ── Approve / Reject / Cancellation modal ── */}
      <Modal open={!!actionModal} onClose={() => setActionModal(null)} title={
        actionModal?.action === 'approve'              ? 'Approve request' :
        actionModal?.action === 'reject'               ? 'Reject request' :
        actionModal?.action === 'approve_cancellation' ? 'Approve cancellation' :
        'Reject cancellation'
      }>
        <p style={{ fontSize: 13, color: '#6b7280', marginBottom: '1rem' }}>
          {actionModal?.action === 'approve'              && 'Optionally leave a note for the employee before approving.'}
          {actionModal?.action === 'reject'               && 'Please provide a reason for rejecting this request.'}
          {actionModal?.action === 'approve_cancellation' && 'The leave will be cancelled and the days returned to the employee\'s allowance.'}
          {actionModal?.action === 'reject_cancellation'  && 'The leave will remain approved. Optionally explain why the cancellation was declined.'}
        </p>
        <Field label={
          actionModal?.action === 'approve'              ? 'Note for employee (optional)' :
          actionModal?.action === 'reject'               ? 'Reason for rejection' :
          actionModal?.action === 'approve_cancellation' ? 'Note for employee (optional)' :
          'Reason for declining cancellation'
        }>
          <textarea
            value={actionNote}
            onChange={e => setActionNote(e.target.value)}
            rows={3}
            placeholder={
              actionModal?.action === 'approve'              ? 'e.g. Approved, enjoy your break!' :
              actionModal?.action === 'reject'               ? 'e.g. Insufficient cover during this period' :
              actionModal?.action === 'approve_cancellation' ? 'e.g. Cancellation approved, days returned to your balance' :
              'e.g. Cover has already been arranged for this period'
            }
            style={{ ...inputStyle, fontFamily: 'inherit', resize: 'vertical' }}
          />
        </Field>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '0.5px solid #e5e7eb', paddingTop: '1rem' }}>
          <Btn size="sm" onClick={() => setActionModal(null)}>Cancel</Btn>
          <Btn size="sm"
            variant={actionModal?.action === 'approve' || actionModal?.action === 'approve_cancellation' ? 'primary' : 'danger'}
            onClick={confirmAction}
            disabled={actionModal?.action === 'reject' && !actionNote.trim()}>
            {actionModal?.action === 'approve'              && 'Confirm approval'}
            {actionModal?.action === 'reject'               && 'Confirm rejection'}
            {actionModal?.action === 'approve_cancellation' && 'Approve cancellation'}
            {actionModal?.action === 'reject_cancellation'  && 'Reject cancellation'}
          </Btn>
        </div>
      </Modal>

      {/* ── Add user / invite modal ── */}
      <Modal open={addUserModal} onClose={() => { setAddUserModal(false); setInviteLink(null) }} title="Add user">

        {inviteLink ? (
          /* Success state — invite email sent by Supabase */
          <div>
            <div style={{ fontSize:32, textAlign:'center', marginBottom:8 }}>✉️</div>
            <div style={{ fontSize:14, fontWeight:500, textAlign:'center', marginBottom:8 }}>
              Invite sent to {inviteLink.name}
            </div>
            <div style={{ fontSize:13, color:'#065f46', background:'#d1fae5', borderRadius:8, padding:'0.75rem', marginBottom:'1rem', border:'0.5px solid #6ee7b7', textAlign:'center' }}>
              An email has been sent to <strong>{inviteLink.email}</strong> with a 6-digit code.
            </div>
            <div style={{ fontSize:12, color:'#6b7280', marginBottom:'1rem', lineHeight:1.6 }}>
              They should go to the sign-in page, click <strong>"Have an invite code?"</strong>,
              and enter their email, the code and a password of their choice. Their account is
              configured with the role and department you set. The code expires in 1 hour; they
              can request a new one from the same screen. If it doesn't arrive, check their spam folder.
            </div>
            <div style={{ display:'flex', gap:8, justifyContent:'flex-end', borderTop:'0.5px solid #e5e7eb', paddingTop:'1rem' }}>
              <Btn size="sm" onClick={() => {
                setAddUserForm({ full_name:'', email:'', role:'employee', department:'', company:'', manager_id:'' })
                setInviteLink(null)
              }}>Invite another</Btn>
              <Btn size="sm" variant="primary" onClick={() => { setAddUserModal(false); setInviteLink(null) }}>Done</Btn>
            </div>
          </div>
        ) : (
          /* Form state */
          <div>
            <div style={{ fontSize: 12, color: '#6b7280', background: '#f9fafb', borderRadius: 8, padding: '0.6rem 0.85rem', marginBottom: '1rem', border: '0.5px solid #e5e7eb', lineHeight: 1.6 }}>
              Fill in the details below and we'll email the employee a 6-digit code.
              They enter it under "Have an invite code?" on the sign-in page to set their password —
              their account is configured automatically.
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <Field label="Full name *">
                <input style={inputStyle} value={addUserForm.full_name}
                  onChange={e => setAddUserForm(f => ({ ...f, full_name: e.target.value }))}
                  placeholder="e.g. Jane Smith" />
              </Field>
              <Field label="Email address *">
                <input style={inputStyle} type="email" value={addUserForm.email}
                  onChange={e => setAddUserForm(f => ({ ...f, email: e.target.value }))}
                  placeholder="jane@company.com" />
              </Field>
            </div>
            <Field label="Role">
              <select style={selectStyle} value={addUserForm.role}
                onChange={e => setAddUserForm(f => ({ ...f, role: e.target.value }))}>
                <option value="employee">Employee</option>
                <option value="manager">Manager</option>
                <option value="admin">Admin</option>
              </select>
            </Field>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <Field label="Department">
                <input style={inputStyle} value={addUserForm.department}
                  onChange={e => setAddUserForm(f => ({ ...f, department: e.target.value }))}
                  placeholder="e.g. Care (Domiciliary)" />
              </Field>
              <Field label="Company">
                <input style={inputStyle} value={addUserForm.company}
                  onChange={e => setAddUserForm(f => ({ ...f, company: e.target.value }))}
                  placeholder="e.g. Axela Care" />
              </Field>
            </div>
            <Field label="Manager">
              <select style={selectStyle} value={addUserForm.manager_id}
                onChange={e => setAddUserForm(f => ({ ...f, manager_id: e.target.value }))}>
                <option value="">No manager assigned</option>
                {activeEmps.filter(e => e.role === 'manager' || e.role === 'admin').map(e => (
                  <option key={e.id} value={e.id}>{e.full_name}</option>
                ))}
              </select>
            </Field>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '0.5px solid #e5e7eb', paddingTop: '1rem' }}>
              <Btn size="sm" onClick={() => setAddUserModal(false)}>Cancel</Btn>
              <Btn size="sm" variant="primary" onClick={createUser} disabled={addUserBusy}>
                {addUserBusy ? 'Creating…' : 'Create invite link'}
              </Btn>
            </div>
          </div>
        )}
      </Modal>

      {/* ── Add leave for employee ── */}
      <Modal open={addLeaveModal} onClose={() => !addLeaveBusy && setAddLeaveModal(false)} title="Add leave for employee">
        <div style={{ fontSize: 12, color: '#6b7280', background: '#f9fafb', borderRadius: 8, padding: '0.6rem 0.85rem', marginBottom: '1rem', border: '0.5px solid #e5e7eb', lineHeight: 1.6 }}>
          For absences the employee can't request themselves, such as sickness. It's recorded as
          approved, shows on the team calendar and comes off their balance like any approved leave.
        </div>
        <Field label="Employee">
          <select style={selectStyle} value={addLeaveForm.userId}
            onChange={e => setAddLeaveForm(f => ({ ...f, userId: e.target.value }))}>
            <option value="">Select an employee…</option>
            {employees.map(e => <option key={e.id} value={e.id}>{e.full_name}</option>)}
          </select>
        </Field>
        <Field label="Leave type">
          <select style={selectStyle} value={addLeaveForm.typeId}
            onChange={e => setAddLeaveForm(f => ({ ...f, typeId: e.target.value }))}>
            <option value="">Select a leave type…</option>
            {leaveTypes.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label="First day off">
            <input type="date" style={inputStyle} value={addLeaveForm.start}
              onChange={e => setAddLeaveForm(f => ({ ...f, start: e.target.value, end: f.end && f.end < e.target.value ? e.target.value : f.end }))} />
          </Field>
          <Field label="Last day off">
            <input type="date" style={inputStyle} value={addLeaveForm.end} min={addLeaveForm.start || undefined}
              onChange={e => setAddLeaveForm(f => ({ ...f, end: e.target.value }))} />
          </Field>
        </div>
        <div style={{ fontSize: 11, color: '#9ca3af', margin: '-0.4rem 0 0.75rem' }}>
          The last day off, not the day they're back.
        </div>
        {addLeaveDays != null && (
          <div style={{ fontSize: 12, color: '#065f46', background: '#d1fae5', border: '0.5px solid #6ee7b7', borderRadius: 8, padding: '0.5rem 0.75rem', marginBottom: '0.75rem' }}>
            {addLeaveDays} working day{addLeaveDays === 1 ? '' : 's'} (weekends and public holidays not counted)
          </div>
        )}
        <Field label="Note (optional)">
          <input style={inputStyle} value={addLeaveForm.note} maxLength={500}
            onChange={e => setAddLeaveForm(f => ({ ...f, note: e.target.value }))}
            placeholder="e.g. Fit note received 1 Dec" />
        </Field>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '0.5px solid #e5e7eb', paddingTop: '1rem' }}>
          <Btn size="sm" onClick={() => setAddLeaveModal(false)} disabled={addLeaveBusy}>Cancel</Btn>
          <Btn size="sm" variant="primary" onClick={addLeaveForEmployee} disabled={addLeaveBusy}>
            {addLeaveBusy ? 'Adding…' : 'Add leave'}
          </Btn>
        </div>
      </Modal>

      {/* ── Delete user confirmation ── */}
      <Modal open={!!deleteTarget} onClose={() => !deleteBusy && setDeleteTarget(null)} title="Delete user">
        {deleteTarget && (
          <div>
            <div style={{ fontSize: 13, marginBottom: '0.75rem' }}>
              Delete <strong>{deleteTarget.full_name}</strong> ({deleteTarget.email || 'no email'})?
            </div>
            <ul style={{ fontSize: 12, color: '#374151', lineHeight: 1.7, margin: '0 0 0.75rem', paddingLeft: '1.1rem' }}>
              <li>They'll be removed from Employees and the team calendar.</li>
              <li>They won't be able to sign in, reset their password or receive ComCal emails.</li>
              <li>Pending requests and future booked leave will be cancelled.</li>
              <li>Past leave, reports and the audit log are kept.</li>
            </ul>
            <div style={{ fontSize: 12, color: '#991b1b', background: '#fee2e2', border: '0.5px solid #fca5a5', borderRadius: 8, padding: '0.55rem 0.75rem', marginBottom: '1rem' }}>
              This can't be undone from ComCal.
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '0.5px solid #e5e7eb', paddingTop: '1rem' }}>
              <Btn size="sm" onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>Cancel</Btn>
              <Btn size="sm" variant="danger" onClick={deleteUser} disabled={deleteBusy}>
                {deleteBusy ? 'Deleting…' : 'Delete user'}
              </Btn>
            </div>
          </div>
        )}
      </Modal>

      {/* ── Employee edit modal ── */}
      <Modal open={empModal} onClose={() => setEmpModal(false)} title="Edit employee">
        <Field label="Full name">
          <input style={inputStyle} value={empForm.full_name} onChange={e => setEmpForm(f => ({ ...f, full_name: e.target.value }))} />
        </Field>
        <Field label="Role">
          <select style={selectStyle} value={empForm.role} onChange={e => setEmpForm(f => ({ ...f, role: e.target.value }))}>
            <option value="employee">Employee</option>
            <option value="manager">Manager</option>
            <option value="admin">Admin</option>
          </select>
        </Field>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label="Company">
            <input style={inputStyle} value={empForm.company} onChange={e => setEmpForm(f => ({ ...f, company: e.target.value }))} placeholder="e.g. Axela" />
          </Field>
          <Field label="Department">
            <input style={inputStyle} value={empForm.department} onChange={e => setEmpForm(f => ({ ...f, department: e.target.value }))} placeholder="e.g. Operations" />
          </Field>
        </div>
        <Field label="Manager">
          <select style={selectStyle} value={empForm.manager_id} onChange={e => setEmpForm(f => ({ ...f, manager_id: e.target.value }))}>
            <option value="">No manager assigned</option>
            {activeEmps.filter(e => e.id !== empEditing && (e.role === 'manager' || e.role === 'admin')).map(e => (
              <option key={e.id} value={e.id}>{e.full_name}</option>
            ))}
          </select>
        </Field>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '0.5px solid #e5e7eb', paddingTop: '1rem' }}>
          <Btn size="sm" onClick={() => setEmpModal(false)}>Cancel</Btn>
          <Btn size="sm" variant="primary" onClick={saveEmployee}>Save changes</Btn>
        </div>
      </Modal>

    </div>
  )
}


// ═══════════════════════════════════════════════════════════════
// AI REVIEW TAB  (self-contained, uses useState from React scope)
// ═══════════════════════════════════════════════════════════════

function AIReviewTab({ requests, employees }) {
  const [selectedId, setSelectedId] = React.useState(null)
  const [aiLoading,  setAiLoading]  = React.useState(false)
  const [aiResult,   setAiResult]   = React.useState(null)
  const [aiError,    setAiError]    = React.useState(null)
  const [decided,    setDecided]    = React.useState({})

  const pending  = requests.filter(r => r.status === 'pending')
  const selected = pending.find(r => r.id === selectedId)
  const fmtS = s => s ? new Date(s+'T00:00:00').toLocaleDateString(undefined,{day:'numeric',month:'short'}) : '—'

  const runAI = async (req) => {
    setAiLoading(true); setAiResult(null); setAiError(null)
    const deptName = req.user?.department ?? ''
    const deptSize = employees.filter(e => e.department === deptName).length
    const sys = `You are an intelligent leave approval assistant for a company leave management system.
Your role is to analyse leave requests and provide:
1. A recommendation: APPROVE, REVIEW, or REJECT
2. A confidence score from 0-100
3. A concise operational explanation
4. Any staffing or business risks detected
5. Suggested actions if applicable
Prioritise: maintaining adequate team coverage, avoiding operational risk, fairness, avoiding unnecessary rejection, employee wellbeing.
Rules: Never invent company policies. Only use supplied data. Keep explanations concise and business-focused. If risk is low, favour approval. If uncertain, return REVIEW not REJECT.
Output must be valid JSON only, with keys: recommendation, confidence, explanation, risks (array of strings), suggested_actions (array of strings).`
    const usr = `Analyse this leave request:
Employee: ${req.user?.full_name??'Unknown'}  Role: ${req.user?.role??'employee'}
Department size: ${deptSize||'unknown'} staff
Leave type: ${req.leave_types?.name??'Unknown'}
Dates: ${req.start_date} to ${req.end_date}  Duration: ${req.days_requested} working days
Reason: ${req.reason??'Not provided'}
Conflict flagged: ${req.conflict_flag?'Yes':'No'}
Conflict detail: ${req.conflict_detail??'None'}`
    try {
      const res  = await fetch('https://api.anthropic.com/v1/messages',{ method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ model:'claude-sonnet-4-20250514', max_tokens:800, system:sys, messages:[{role:'user',content:usr}] }) })
      const data = await res.json()
      const raw  = (data.content??[]).map(b=>b.text??'').join('')
      setAiResult(JSON.parse(raw.replace(/```json|```/g,'').trim()))
    } catch(e) { setAiError(e.message) }
    finally { setAiLoading(false) }
  }

  const RC = { APPROVE:{bg:'#E1F5EE',color:'#085041'}, REVIEW:{bg:'#FAEEDA',color:'#633806'}, REJECT:{bg:'#FCEBEB',color:'#791F1F'} }

  return (
    <div>
      <div style={{marginBottom:'1.25rem'}}>
        <div style={{fontSize:15,fontWeight:500}}>AI review</div>
        <div style={{fontSize:13,color:'#6b7280',marginTop:2}}>Claude analyses each pending request for conflicts and coverage risk. You make the final call.</div>
      </div>
      {pending.length===0 ? (
        <div style={{padding:'3rem',textAlign:'center',color:'#9ca3af',fontSize:13,border:'0.5px dashed #e5e7eb',borderRadius:8}}>No pending requests to review.</div>
      ) : (
        <div style={{display:'grid',gridTemplateColumns:'220px 1fr',gap:12}}>
          <div>
            <div style={{fontSize:11,fontWeight:500,color:'#9ca3af',textTransform:'uppercase',letterSpacing:'.07em',marginBottom:'0.5rem'}}>Pending ({pending.filter(r=>!decided[r.id]).length})</div>
            <div style={{border:'0.5px solid #e5e7eb',borderRadius:10,overflow:'hidden'}}>
              {pending.map((r,i)=>(
                <div key={r.id} onClick={()=>{if(!decided[r.id]){setSelectedId(r.id);runAI(r)}}}
                  style={{display:'flex',alignItems:'center',gap:10,padding:'0.65rem 0.85rem',borderBottom:i<pending.length-1?'0.5px solid #f3f4f6':'none',cursor:decided[r.id]?'default':'pointer',background:selectedId===r.id?'#f0fdf4':'transparent',opacity:decided[r.id]?0.4:1}}>
                  <div style={{width:30,height:30,borderRadius:'50%',background:'#E1F5EE',color:'#085041',display:'flex',alignItems:'center',justifyContent:'center',fontSize:11,fontWeight:500,flexShrink:0}}>
                    {(r.user?.full_name??'?').split(' ').map(x=>x[0]).join('')}
                  </div>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontWeight:500,fontSize:12,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
                      {r.user?.full_name??'—'}{r.conflict_flag&&<span style={{marginLeft:4,fontSize:10,color:'#854F0B'}}>⚠</span>}
                    </div>
                    <div style={{fontSize:11,color:'#9ca3af'}}>{fmtS(r.start_date)} · {r.days_requested}d</div>
                  </div>
                  {decided[r.id]&&<span style={{fontSize:10,fontWeight:500,padding:'1px 6px',borderRadius:8,background:decided[r.id]==='approved'?'#E1F5EE':'#FCEBEB',color:decided[r.id]==='approved'?'#085041':'#791F1F'}}>{decided[r.id]}</span>}
                </div>
              ))}
            </div>
          </div>
          <div>
            {!selectedId&&<div style={{padding:'3rem 0',textAlign:'center',color:'#9ca3af',fontSize:13}}>← Select a request to run AI analysis</div>}
            {selectedId&&aiLoading&&(
              <div style={{border:'0.5px solid #e5e7eb',borderRadius:10,padding:'2.5rem',textAlign:'center'}}>
                <div style={{display:'inline-block',width:18,height:18,border:'2px solid #e5e7eb',borderTopColor:'#1D9E75',borderRadius:'50%',animation:'spin .6s linear infinite'}}/>
                <div style={{marginTop:12,fontSize:13,color:'#9ca3af'}}>Analysing with AI…</div>
                <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
              </div>
            )}
            {selectedId&&!aiLoading&&aiError&&(
              <div style={{border:'0.5px solid #fca5a5',borderRadius:10,padding:'1.25rem',color:'#991b1b',fontSize:13}}>AI analysis failed: {aiError}</div>
            )}
            {selectedId&&!aiLoading&&aiResult&&selected&&(
              <div style={{border:'0.5px solid #e5e7eb',borderRadius:10,overflow:'hidden'}}>
                <div style={{padding:'0.85rem 1rem',borderBottom:'0.5px solid #e5e7eb',display:'flex',alignItems:'center',justifyContent:'space-between',background:'#fafafa'}}>
                  <div>
                    <div style={{fontWeight:500,fontSize:13}}>{selected.user?.full_name}</div>
                    <div style={{fontSize:11,color:'#9ca3af'}}>{selected.leave_types?.name} · {fmtS(selected.start_date)}–{fmtS(selected.end_date)} · {selected.days_requested}d{selected.conflict_flag&&<span style={{marginLeft:6,color:'#854F0B'}}>⚠ conflict</span>}</div>
                  </div>
                  <span style={{display:'inline-flex',padding:'4px 12px',borderRadius:20,fontSize:12,fontWeight:500,...RC[aiResult.recommendation]}}>{aiResult.recommendation}</span>
                </div>
                <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8,padding:'0.85rem 1rem',borderBottom:'0.5px solid #e5e7eb'}}>
                  <div style={{background:'#f9fafb',borderRadius:8,padding:'0.65rem 0.75rem'}}>
                    <div style={{fontSize:11,color:'#9ca3af',marginBottom:2}}>Confidence</div>
                    <div style={{fontSize:18,fontWeight:500}}>{aiResult.confidence}%</div>
                    <div style={{height:4,borderRadius:2,background:'#e5e7eb',overflow:'hidden',marginTop:4}}><div style={{width:`${aiResult.confidence}%`,height:'100%',background:aiResult.confidence>70?'#1D9E75':aiResult.confidence>40?'#EF9F27':'#E24B4A',borderRadius:2}}/></div>
                  </div>
                  <div style={{background:'#f9fafb',borderRadius:8,padding:'0.65rem 0.75rem'}}>
                    <div style={{fontSize:11,color:'#9ca3af',marginBottom:2}}>Risks flagged</div>
                    <div style={{fontSize:18,fontWeight:500}}>{aiResult.risks?.length??0}</div>
                    <div style={{fontSize:10,color:'#9ca3af'}}>from AI analysis</div>
                  </div>
                </div>
                <div style={{padding:'1rem'}}>
                  <div style={{fontSize:11,fontWeight:500,color:'#9ca3af',textTransform:'uppercase',letterSpacing:'.07em',marginBottom:'0.4rem'}}>Assessment</div>
                  <p style={{fontSize:13,color:'#374151',lineHeight:1.6,marginBottom:'1rem'}}>{aiResult.explanation}</p>
                  {aiResult.risks?.length>0&&(
                    <div style={{marginBottom:'1rem'}}>
                      <div style={{fontSize:11,fontWeight:500,color:'#9ca3af',textTransform:'uppercase',letterSpacing:'.07em',marginBottom:'0.4rem'}}>Risks</div>
                      <div style={{display:'flex',flexWrap:'wrap',gap:4}}>{aiResult.risks.map((r,i)=><span key={i} style={{fontSize:11,padding:'3px 8px',borderRadius:12,border:'0.5px solid #e5e7eb',background:'#fafafa',color:'#6b7280'}}>⚠ {r}</span>)}</div>
                    </div>
                  )}
                  {aiResult.suggested_actions?.length>0&&(
                    <div style={{marginBottom:'1rem'}}>
                      <div style={{fontSize:11,fontWeight:500,color:'#9ca3af',textTransform:'uppercase',letterSpacing:'.07em',marginBottom:'0.4rem'}}>Suggested actions</div>
                      {aiResult.suggested_actions.map((a,i)=><div key={i} style={{fontSize:12,color:'#374151',padding:'4px 0',borderBottom:'0.5px solid #f3f4f6',display:'flex',gap:8}}><span style={{color:'#1D9E75'}}>→</span>{a}</div>)}
                    </div>
                  )}
                  <div style={{display:'flex',gap:8,justifyContent:'flex-end',borderTop:'0.5px solid #e5e7eb',paddingTop:'1rem'}}>
                    <button onClick={()=>setDecided(d=>({...d,[selectedId]:'rejected'}))} style={{fontSize:12,padding:'0.35rem 0.75rem',border:'0.5px solid #fca5a5',borderRadius:8,background:'transparent',color:'#991b1b',cursor:'pointer',fontFamily:'inherit'}}>Reject</button>
                    <button onClick={()=>setDecided(d=>({...d,[selectedId]:'review'}))} style={{fontSize:12,padding:'0.35rem 0.75rem',border:'0.5px solid #fcd34d',borderRadius:8,background:'transparent',color:'#92400e',cursor:'pointer',fontFamily:'inherit'}}>Flag for review</button>
                    <button onClick={()=>setDecided(d=>({...d,[selectedId]:'approved'}))} style={{fontSize:12,padding:'0.35rem 0.75rem',border:'none',borderRadius:8,background:'#1D9E75',color:'#fff',cursor:'pointer',fontFamily:'inherit'}}>Approve</button>
                  </div>
                  <p style={{fontSize:11,color:'#9ca3af',marginTop:'0.5rem',textAlign:'right'}}>Decisions are UI-only — wire to Supabase in Claude Code.</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

