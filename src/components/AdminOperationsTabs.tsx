import React, { useState, useEffect } from 'react';
import {
  PhoneCall,
  MessageSquare,
  Calendar,
  Activity,
  ShieldAlert,
  Plus,
  Trash2,
  Send,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ExternalLink
} from 'lucide-react';
import { getAdminAuthHeaders } from '../utils/adminAuthHeaders.ts';
import { safeFetchJson } from '../utils/safeFetch.ts';
import { createCalendarEvent } from '../utils/googleCalendar.ts';

export type AdminOpsSection = 'calls' | 'sms' | 'appointments' | 'integrations' | 'securityLogs';

interface AdminOperationsTabsProps {
  section: AdminOpsSection;
}

export const AdminOperationsTabs: React.FC<AdminOperationsTabsProps> = ({ section }) => {
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Calls state
  const [callStatuses, setCallStatuses] = useState<string[]>([
    'To Call',
    'Call Scheduled',
    'Attempted',
    'Customer Contacted',
    'Follow-up Required',
    'Completed'
  ]);
  const [calls, setCalls] = useState<any[]>([]);
  const [callFilter, setCallFilter] = useState('all');
  const [newCall, setNewCall] = useState({
    customerName: '',
    phone: '',
    email: '',
    relatedReference: '',
    relatedType: 'Repair',
    priority: 'Normal',
    status: 'To Call',
    scheduledFor: '',
    notes: ''
  });
  const [creatingCall, setCreatingCall] = useState(false);

  // SMS state
  const [twilioConfigured, setTwilioConfigured] = useState(false);
  const [smsLogs, setSmsLogs] = useState<any[]>([]);
  const [smsOptOuts, setSmsOptOuts] = useState<string[]>([]);
  const [smsForm, setSmsForm] = useState({
    phone: '',
    recipientName: '',
    relatedReference: '',
    message: '',
    hasConsent: true
  });
  const [optOutInput, setOptOutInput] = useState('');
  const [sendingSms, setSendingSms] = useState(false);

  // Appointments state
  const [appointments, setAppointments] = useState<any[]>([]);
  const [newApt, setNewApt] = useState({
    customerName: '',
    customerEmail: '',
    customerPhone: '',
    serviceType: 'Repair Drop-off',
    relatedReference: '',
    scheduledStart: '',
    scheduledEnd: '',
    notes: '',
    syncToGoogleCalendar: true
  });
  const [savingApt, setSavingApt] = useState(false);

  // Integrations & Security Logs
  const [integrations, setIntegrations] = useState<any | null>(null);
  const [securityLogs, setSecurityLogs] = useState<any[]>([]);

  const loadSectionData = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const headers = await getAdminAuthHeaders();
      if (section === 'calls') {
        const { ok, data, error } = await safeFetchJson<any>('/api/admin/calls', { headers });
        if (!ok || !data?.success) throw new Error(error || 'Failed to load calls');
        setCalls(data.calls || []);
        if (Array.isArray(data.statuses)) setCallStatuses(data.statuses);
      } else if (section === 'sms') {
        const { ok, data, error } = await safeFetchJson<any>('/api/admin/sms', { headers });
        if (!ok || !data?.success) throw new Error(error || 'Failed to load SMS logs');
        setTwilioConfigured(Boolean(data.twilioConfigured));
        setSmsLogs(data.logs || []);
        setSmsOptOuts(data.optOuts || []);
      } else if (section === 'appointments') {
        const { ok, data, error } = await safeFetchJson<any>('/api/admin/appointments', { headers });
        if (!ok || !data?.success) throw new Error(error || 'Failed to load appointments');
        setAppointments(data.appointments || []);
      } else if (section === 'integrations') {
        const { ok, data, error } = await safeFetchJson<any>('/api/admin/integrations', { headers });
        if (!ok || !data?.success) throw new Error(error || 'Failed to load integration health');
        setIntegrations(data);
      } else if (section === 'securityLogs') {
        const { ok, data, error } = await safeFetchJson<any>('/api/admin/security-logs', { headers });
        if (!ok || !data?.success) throw new Error(error || 'Failed to load security audit logs');
        setSecurityLogs(data.logs || []);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setNotice(null);
    setErrorMsg(null);
    loadSectionData();
  }, [section]);

  // Call handlers
  const handleCreateCall = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingCall(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/calls', {
        method: 'POST',
        headers,
        body: JSON.stringify(newCall)
      });
      if (!ok || !data?.success) throw new Error(error || data?.error || 'Failed to log call');
      setNewCall({
        customerName: '',
        phone: '',
        email: '',
        relatedReference: '',
        relatedType: 'Repair',
        priority: 'Normal',
        status: 'To Call',
        scheduledFor: '',
        notes: ''
      });
      setNotice('Call entry added to workshop queue.');
      await loadSectionData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to add call');
    } finally {
      setCreatingCall(false);
    }
  };

  const handleUpdateCallStatus = async (id: string, status: string) => {
    setErrorMsg(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>(`/api/admin/calls/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ status })
      });
      if (!ok || !data?.success) throw new Error(error || 'Failed to update call status');
      await loadSectionData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Call status update failed');
    }
  };

  const handleDeleteCall = async (id: string) => {
    setErrorMsg(null);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, error } = await safeFetchJson<any>(`/api/admin/calls/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers
      });
      if (!ok) throw new Error(error || 'Failed to delete call');
      await loadSectionData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to delete call');
    }
  };

  // SMS handlers
  const handleSendSms = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!twilioConfigured) {
      setErrorMsg('SMS not configured — email notifications continue to operate independently.');
      return;
    }
    setSendingSms(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/sms/send', {
        method: 'POST',
        headers,
        body: JSON.stringify(smsForm)
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'SMS dispatch failed');
      }
      setSmsForm({ phone: '', recipientName: '', relatedReference: '', message: '', hasConsent: true });
      setNotice(`SMS delivered to ${data.log?.recipientPhone || smsForm.phone}.`);
      await loadSectionData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to send SMS');
      await loadSectionData();
    } finally {
      setSendingSms(false);
    }
  };

  const handleToggleOptOut = async (phone: string, optedOut: boolean) => {
    setErrorMsg(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/sms/opt-out', {
        method: 'POST',
        headers,
        body: JSON.stringify({ phone, optedOut })
      });
      if (!ok || !data?.success) throw new Error(error || data?.error || 'Failed updating STOP opt-out list');
      setOptOutInput('');
      setNotice(optedOut ? `Added ${data.phone} to STOP opt-out list.` : `Removed ${data.phone} from opt-outs.`);
      await loadSectionData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed updating opt-out status');
    }
  };

  // Appointments handlers
  const handleCreateAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingApt(true);
    setErrorMsg(null);
    setNotice(null);

    try {
      let googleCalendarEventId: string | null = null;
      const startDate = new Date(newApt.scheduledStart);
      if (Number.isNaN(startDate.getTime())) {
        throw new Error('Select a valid start date/time.');
      }
      const endDate = newApt.scheduledEnd
        ? new Date(newApt.scheduledEnd)
        : new Date(startDate.getTime() + 45 * 60 * 1000);

      if (newApt.syncToGoogleCalendar) {
        try {
          const ev = await createCalendarEvent({
            summary: `QTR ${newApt.serviceType}: ${newApt.customerName}`,
            description: `Customer: ${newApt.customerName}${newApt.customerPhone ? ` (${newApt.customerPhone})` : ''}${newApt.relatedReference ? `\nRef: ${newApt.relatedReference}` : ''}\n${newApt.notes || ''}`,
            startIso: startDate.toISOString(),
            endIso: endDate.toISOString()
          });
          googleCalendarEventId = ev.id;
        } catch (calErr: any) {
          setNotice(`Appointment saved locally; Google Calendar sync skipped (${calErr?.message || 'Sign in with Calendar access'}).`);
        }
      }

      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/appointments', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          customerName: newApt.customerName,
          customerEmail: newApt.customerEmail,
          customerPhone: newApt.customerPhone,
          serviceType: newApt.serviceType,
          relatedReference: newApt.relatedReference,
          scheduledStart: startDate.toISOString(),
          scheduledEnd: endDate.toISOString(),
          notes: newApt.notes,
          googleCalendarEventId
        })
      });
      if (!ok || !data?.success) throw new Error(error || data?.error || 'Failed to save appointment');

      setNewApt({
        customerName: '',
        customerEmail: '',
        customerPhone: '',
        serviceType: 'Repair Drop-off',
        relatedReference: '',
        scheduledStart: '',
        scheduledEnd: '',
        notes: '',
        syncToGoogleCalendar: true
      });
      if (googleCalendarEventId) {
        setNotice(`Appointment booked and synced to Google Calendar (${googleCalendarEventId}).`);
      } else {
        setNotice('Appointment created in workshop schedule.');
      }
      await loadSectionData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to create appointment');
    } finally {
      setSavingApt(false);
    }
  };

  const handleUpdateAppointmentStatus = async (id: string, status: string) => {
    setErrorMsg(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, error } = await safeFetchJson<any>(`/api/admin/appointments/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ status })
      });
      if (!ok) throw new Error(error || 'Failed updating appointment');
      await loadSectionData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Appointment update failed');
    }
  };

  const handleDeleteAppointment = async (id: string) => {
    setErrorMsg(null);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, error } = await safeFetchJson<any>(`/api/admin/appointments/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers
      });
      if (!ok) throw new Error(error || 'Failed deleting appointment');
      await loadSectionData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed deleting appointment');
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {errorMsg && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 font-semibold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* CALL MANAGEMENT */}
      {section === 'calls' && (
        <div className="space-y-4">
          <form onSubmit={handleCreateCall} className="bg-white p-5 rounded-2xl border border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <PhoneCall className="w-4 h-4 text-amber-500" />
                <span>Call Management &amp; Callback Queue</span>
              </h2>
              <button
                type="button"
                onClick={loadSectionData}
                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 font-semibold text-slate-700 flex items-center gap-1"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
              <input
                type="text"
                required
                placeholder="Customer Name *"
                value={newCall.customerName}
                onChange={(e) => setNewCall({ ...newCall, customerName: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl"
              />
              <input
                type="text"
                required
                placeholder="Phone (e.g. 04XX XXX XXX) *"
                value={newCall.phone}
                onChange={(e) => setNewCall({ ...newCall, phone: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl"
              />
              <input
                type="text"
                placeholder="Related Ref # (optional)"
                value={newCall.relatedReference}
                onChange={(e) => setNewCall({ ...newCall, relatedReference: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
              <select
                value={newCall.status}
                onChange={(e) => setNewCall({ ...newCall, status: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl bg-white font-semibold"
              >
                {callStatuses.map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </select>
              <select
                value={newCall.priority}
                onChange={(e) => setNewCall({ ...newCall, priority: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl bg-white font-semibold"
              >
                <option value="Normal">Priority: Normal</option>
                <option value="Urgent">Priority: Urgent</option>
              </select>
              <input
                type="text"
                placeholder="Scheduled window (optional)"
                value={newCall.scheduledFor}
                onChange={(e) => setNewCall({ ...newCall, scheduledFor: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl"
              />
              <input
                type="text"
                placeholder="Call notes..."
                value={newCall.notes}
                onChange={(e) => setNewCall({ ...newCall, notes: e.target.value })}
                className="sm:col-span-2 lg:col-span-1 px-3 py-2 border border-slate-300 rounded-xl"
              />
              <button
                type="submit"
                disabled={creatingCall}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black flex items-center justify-center gap-1.5"
              >
                {creatingCall ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                <span>Add Call Entry</span>
              </button>
            </div>
          </form>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-800">Active Call Queue ({calls.length})</span>
              <select
                value={callFilter}
                onChange={(e) => setCallFilter(e.target.value)}
                className="px-3 py-1.5 border border-slate-200 rounded-xl bg-white font-semibold"
              >
                <option value="all">All Statuses</option>
                {callStatuses.map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
                  <tr>
                    <th className="p-3">Customer &amp; Phone</th>
                    <th className="p-3">Ref / Priority</th>
                    <th className="p-3">Notes &amp; Schedule</th>
                    <th className="p-3">Status</th>
                    <th className="p-3 text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {calls
                    .filter((c) => callFilter === 'all' || c.status === callFilter)
                    .map((c) => (
                      <tr key={c.id}>
                        <td className="p-3">
                          <div className="font-bold text-slate-900">{c.customerName}</div>
                          <div className="font-mono text-[11px] text-amber-700">{c.phone}</div>
                        </td>
                        <td className="p-3">
                          {c.relatedReference && <div className="font-mono font-bold text-slate-800">{c.relatedReference}</div>}
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${c.priority === 'Urgent' ? 'bg-rose-100 text-rose-800' : 'bg-slate-100 text-slate-700'}`}>
                            {c.priority}
                          </span>
                        </td>
                        <td className="p-3">
                          {c.scheduledFor && <div className="font-semibold text-slate-800">Window: {c.scheduledFor}</div>}
                          <div className="text-slate-600">{c.notes || '—'}</div>
                        </td>
                        <td className="p-3">
                          <select
                            value={c.status}
                            onChange={(e) => handleUpdateCallStatus(c.id, e.target.value)}
                            className="px-2.5 py-1.5 border border-slate-300 rounded-xl bg-white font-semibold text-[11px]"
                          >
                            {callStatuses.map((st) => (
                              <option key={st} value={st}>{st}</option>
                            ))}
                          </select>
                        </td>
                        <td className="p-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteCall(c.id)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            title="Delete call log"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  {calls.length === 0 && (
                    <tr>
                      <td colSpan={5} className="p-8 text-center text-slate-400">
                        No callback records logged yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SMS NOTIFICATIONS (OPTIONAL) */}
      {section === 'sms' && (
        <div className="space-y-4">
          <div className={`p-4 rounded-2xl border flex flex-wrap items-center justify-between gap-3 ${
            twilioConfigured ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-slate-50 border-slate-200 text-slate-800'
          }`}>
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-black text-sm">
                <MessageSquare className="w-4 h-4 text-sky-600" />
                <span>
                  {twilioConfigured ? 'SMS Notifications: Configured & Ready (Twilio)' : 'SMS not configured'}
                </span>
              </div>
              <p className="text-[11px] text-slate-600">
                {twilioConfigured
                  ? 'SMS notifications are active alongside Gmail email notifications.'
                  : 'SMS is optional. Email notifications, repair tracking, Firebase, and daily scheduled checks work independently. You can connect an SMS provider later in server settings without rebuilding.'}
              </p>
            </div>
            <button
              type="button"
              onClick={loadSectionData}
              className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 font-bold text-slate-700"
            >
              Refresh Status
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <form onSubmit={handleSendSms} className="bg-white p-5 rounded-2xl border border-slate-200 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-black text-sm text-slate-900">Send Customer SMS</h3>
                {!twilioConfigured && (
                  <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-600">
                    SMS not configured
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  type="text"
                  required
                  disabled={!twilioConfigured}
                  placeholder="AU Mobile (04XX XXX XXX) *"
                  value={smsForm.phone}
                  onChange={(e) => setSmsForm({ ...smsForm, phone: e.target.value })}
                  className="px-3 py-2 border border-slate-300 rounded-xl font-mono disabled:bg-slate-50 disabled:text-slate-400"
                />
                <input
                  type="text"
                  disabled={!twilioConfigured}
                  placeholder="Reference # (optional)"
                  value={smsForm.relatedReference}
                  onChange={(e) => setSmsForm({ ...smsForm, relatedReference: e.target.value })}
                  className="px-3 py-2 border border-slate-300 rounded-xl font-mono disabled:bg-slate-50 disabled:text-slate-400"
                />
              </div>
              <input
                type="text"
                disabled={!twilioConfigured}
                placeholder="Customer Name (optional)"
                value={smsForm.recipientName}
                onChange={(e) => setSmsForm({ ...smsForm, recipientName: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl disabled:bg-slate-50 disabled:text-slate-400"
              />
              <textarea
                rows={3}
                required
                disabled={!twilioConfigured}
                placeholder={twilioConfigured ? 'SMS message text (include Reply STOP to opt out)...' : 'SMS not configured — optional Twilio credentials not connected yet.'}
                value={smsForm.message}
                onChange={(e) => setSmsForm({ ...smsForm, message: e.target.value })}
                className="w-full p-2.5 border border-slate-300 rounded-xl disabled:bg-slate-50 disabled:text-slate-400"
              />
              <label className="flex items-center gap-2 font-semibold text-slate-700">
                <input
                  type="checkbox"
                  disabled={!twilioConfigured}
                  checked={smsForm.hasConsent}
                  onChange={(e) => setSmsForm({ ...smsForm, hasConsent: e.target.checked })}
                  className="h-4 w-4 accent-amber-500"
                />
                <span>Customer explicitly opted in to SMS updates</span>
              </label>
              <button
                type="submit"
                disabled={sendingSms || !twilioConfigured}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-black disabled:opacity-50 text-amber-400 font-black flex items-center gap-1.5"
              >
                {sendingSms ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span>{twilioConfigured ? 'Send SMS' : 'SMS not configured'}</span>
              </button>
            </form>

            <div className="bg-white p-5 rounded-2xl border border-slate-200 space-y-3">
              <h3 className="font-black text-sm text-slate-900">STOP Opt-Out Suppression List ({smsOptOuts.length})</h3>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={optOutInput}
                  onChange={(e) => setOptOutInput(e.target.value)}
                  placeholder="04XX XXX XXX or +614..."
                  className="flex-1 px-3 py-2 border border-slate-300 rounded-xl font-mono"
                />
                <button
                  type="button"
                  onClick={() => optOutInput.trim() && handleToggleOptOut(optOutInput.trim(), true)}
                  className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold"
                >
                  Block (STOP)
                </button>
              </div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {smsOptOuts.length === 0 ? (
                  <div className="text-slate-400 py-4 text-center">No opted-out numbers recorded.</div>
                ) : (
                  smsOptOuts.map((num) => (
                    <div key={num} className="flex items-center justify-between px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 font-mono">
                      <span>{num}</span>
                      <button
                        type="button"
                        onClick={() => handleToggleOptOut(num, false)}
                        className="text-[11px] font-sans font-bold text-slate-600 hover:text-emerald-700"
                      >
                        Unblock
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 font-bold text-slate-900">
              SMS Dispatch Audit Log ({smsLogs.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
                  <tr>
                    <th className="p-3">Time</th>
                    <th className="p-3">Recipient</th>
                    <th className="p-3">Message</th>
                    <th className="p-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {smsLogs.map((l) => (
                    <tr key={l.id}>
                      <td className="p-3 whitespace-nowrap">{new Date(l.sentAt).toLocaleString('en-AU')}</td>
                      <td className="p-3 font-mono font-bold text-slate-900">{l.recipientPhone}</td>
                      <td className="p-3">
                        <div>{l.message}</div>
                        {l.errorMessage && <div className="text-[10px] text-rose-600">{l.errorMessage}</div>}
                      </td>
                      <td className="p-3 uppercase font-bold text-[10px]">{l.status}</td>
                    </tr>
                  ))}
                  {smsLogs.length === 0 && (
                    <tr>
                      <td colSpan={4} className="p-8 text-center text-slate-400">No SMS attempts logged yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* APPOINTMENTS & GOOGLE CALENDAR */}
      {section === 'appointments' && (
        <div className="space-y-4">
          <form onSubmit={handleCreateAppointment} className="bg-white p-5 rounded-2xl border border-slate-200 space-y-3">
            <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-amber-500" />
              <span>Book Workshop Appointment &amp; Google Calendar Sync</span>
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="text"
                required
                placeholder="Customer Name *"
                value={newApt.customerName}
                onChange={(e) => setNewApt({ ...newApt, customerName: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl"
              />
              <input
                type="email"
                placeholder="Customer Email"
                value={newApt.customerEmail}
                onChange={(e) => setNewApt({ ...newApt, customerEmail: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl"
              />
              <input
                type="text"
                placeholder="Phone"
                value={newApt.customerPhone}
                onChange={(e) => setNewApt({ ...newApt, customerPhone: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl"
              />
              <select
                value={newApt.serviceType}
                onChange={(e) => setNewApt({ ...newApt, serviceType: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl bg-white font-semibold"
              >
                <option value="Repair Drop-off">Repair Drop-off</option>
                <option value="Collection">Collection</option>
                <option value="PC Build Consultation">PC Build Consultation</option>
                <option value="Upgrade Assessment">Upgrade Assessment</option>
              </select>
              <input
                type="datetime-local"
                required
                value={newApt.scheduledStart}
                onChange={(e) => setNewApt({ ...newApt, scheduledStart: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl"
              />
              <input
                type="text"
                placeholder="Ref # (optional)"
                value={newApt.relatedReference}
                onChange={(e) => setNewApt({ ...newApt, relatedReference: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={newApt.syncToGoogleCalendar}
                  onChange={(e) => setNewApt({ ...newApt, syncToGoogleCalendar: e.target.checked })}
                  className="h-4 w-4 accent-amber-500"
                />
                <span>Also add event to primary Google Calendar (Australia/Melbourne)</span>
              </label>
              <button
                type="submit"
                disabled={savingApt}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black flex items-center gap-1.5"
              >
                {savingApt ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                <span>Create Appointment</span>
              </button>
            </div>
          </form>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
                  <tr>
                    <th className="p-3">When (Melbourne)</th>
                    <th className="p-3">Customer</th>
                    <th className="p-3">Type &amp; Ref</th>
                    <th className="p-3">Calendar Link</th>
                    <th className="p-3">Status</th>
                    <th className="p-3 text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {appointments.map((apt) => (
                    <tr key={apt.id}>
                      <td className="p-3 font-mono font-semibold text-slate-900">
                        {new Date(apt.scheduledStart).toLocaleString('en-AU', { timeZone: 'Australia/Melbourne' })}
                      </td>
                      <td className="p-3">
                        <div className="font-bold text-slate-900">{apt.customerName}</div>
                        <div className="text-[10px] text-slate-500">{apt.customerPhone || apt.customerEmail || '—'}</div>
                      </td>
                      <td className="p-3">
                        <div className="font-semibold text-slate-800">{apt.serviceType}</div>
                        {apt.relatedReference && <div className="font-mono text-[10px] text-amber-700">{apt.relatedReference}</div>}
                      </td>
                      <td className="p-3">
                        {apt.googleCalendarEventId ? (
                          <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px] inline-flex items-center gap-1">
                            <ExternalLink className="w-2.5 h-2.5" /> Synced
                          </span>
                        ) : (
                          <span className="text-slate-400">Workshop only</span>
                        )}
                      </td>
                      <td className="p-3">
                        <select
                          value={apt.status}
                          onChange={(e) => handleUpdateAppointmentStatus(apt.id, e.target.value)}
                          className="px-2.5 py-1 border border-slate-300 rounded-xl bg-white font-semibold text-[11px]"
                        >
                          <option value="Scheduled">Scheduled</option>
                          <option value="Confirmed">Confirmed</option>
                          <option value="Completed">Completed</option>
                          <option value="Cancelled">Cancelled</option>
                        </select>
                      </td>
                      <td className="p-3 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteAppointment(apt.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {appointments.length === 0 && (
                    <tr>
                      <td colSpan={6} className="p-8 text-center text-slate-400">No appointments booked yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* INTEGRATIONS HEALTH */}
      {section === 'integrations' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <Activity className="w-4 h-4 text-amber-500" />
              <span>Integration Status &amp; Melbourne Schedule Health</span>
            </h2>
            <button
              type="button"
              onClick={loadSectionData}
              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 font-bold text-slate-700"
            >
              Refresh Health
            </button>
          </div>
          {integrations ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {[
                { label: 'Firebase Project', val: integrations.firebaseProjectId || 'Not set', ok: Boolean(integrations.firebaseProjectId) },
                { label: 'Gemini AI Engine', val: integrations.geminiConfigured ? 'Configured' : 'Local fallback mode', ok: Boolean(integrations.geminiConfigured) },
                { label: 'SMS Notifications (Optional)', val: integrations.twilioConfigured ? 'Configured (Twilio)' : 'SMS not configured', ok: Boolean(integrations.twilioConfigured) },
                { label: 'Cron Secret Protection', val: integrations.cronSecretConfigured ? 'CRON_SECRET active' : 'CRON_SECRET not set', ok: Boolean(integrations.cronSecretConfigured) },
                { label: 'Gmail OAuth Client', val: 'Configured (Client OAuth popup)', ok: true },
                { label: 'Persistence Mode', val: integrations.readOnlyDeployment ? 'Serverless /tmp (non-durable)' : 'Local JSON + Firestore sync', ok: !integrations.readOnlyDeployment }
              ].map((card) => (
                <div key={card.label} className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-1">
                  <div className="text-[10px] uppercase font-bold text-slate-500">{card.label}</div>
                  <div className={`font-bold ${card.ok ? 'text-emerald-700' : 'text-amber-700'}`}>{card.val}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-8 text-center text-slate-400">Loading integration health...</div>
          )}
        </div>
      )}

      {/* SECURITY AUDIT LOGS */}
      {section === 'securityLogs' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-500" />
              <span>Admin Security &amp; Access Audit Log ({securityLogs.length})</span>
            </h2>
            <button
              type="button"
              onClick={loadSectionData}
              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 font-bold text-slate-700"
            >
              Refresh
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-600">
              <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
                <tr>
                  <th className="p-3">Timestamp</th>
                  <th className="p-3">Actor</th>
                  <th className="p-3">Action</th>
                  <th className="p-3">Outcome</th>
                  <th className="p-3">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {securityLogs.map((log, i) => (
                  <tr key={log.id || i}>
                    <td className="p-3 whitespace-nowrap">{new Date(log.timestamp).toLocaleString('en-AU')}</td>
                    <td className="p-3 font-mono font-semibold text-slate-900">{log.actorEmail || 'anonymous'}</td>
                    <td className="p-3 font-semibold">{log.action} · {log.target}</td>
                    <td className="p-3">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                        log.outcome === 'allowed' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                      }`}>
                        {log.outcome}
                      </span>
                    </td>
                    <td className="p-3 text-slate-600">{log.detail || '—'}</td>
                  </tr>
                ))}
                {securityLogs.length === 0 && (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-slate-400">No security audit events recorded yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
