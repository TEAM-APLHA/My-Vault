'use strict';
(function (root) {
  const TIME_ZONE = 'Asia/Kolkata';
  function indiaDate(value = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value);
    const part = type => parts.find(item => item.type === type)?.value || '';
    return `${part('year')}-${part('month')}-${part('day')}`;
  }
  function indiaTime(value = new Date()) {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(value);
    const part = type => parts.find(item => item.type === type)?.value || '00';
    return `${part('hour')}:${part('minute')}`;
  }
  function dueTimestamp(date, time = '09:00') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(time))) return null;
    const [year, month, day] = date.split('-').map(Number), parsed = new Date(Date.UTC(year, month - 1, day));
    if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return null;
    return new Date(`${date}T${time}:00+05:30`);
  }
  function daysUntilIndiaDate(date, now = new Date()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return NaN;
    const target = Date.parse(`${date}T00:00:00Z`), today = Date.parse(`${indiaDate(now)}T00:00:00Z`);
    return Number.isFinite(target) && Number.isFinite(today) ? Math.round((target - today) / 86400000) : NaN;
  }
  function emiDueStatus(date, time = '09:00', now = new Date()) {
    const due = dueTimestamp(date, time);
    if (!due) return { status: 'pending', days: NaN };
    const days = daysUntilIndiaDate(date, now);
    if (due <= now) return { status: 'overdue', days };
    if (days === 0) return { status: 'due today', days };
    if (days === 1) return { status: 'due tomorrow', days };
    return { status: 'pending', days };
  }
  function dailyReminderSlots(randomMinute) {
    const fixed = [
      { id: 'morning', label: 'Morning', minute: 9 * 60 },
      { id: 'afternoon', label: 'Afternoon', minute: 13 * 60 },
      { id: 'evening', label: 'Evening', minute: 17 * 60 },
      { id: 'night', label: 'Night', minute: 21 * 60 }
    ];
    const minute = Number(randomMinute);
    if (!Number.isInteger(minute) || minute < 8 * 60 || minute > 22 * 60 || fixed.some(slot => Math.abs(slot.minute - minute) < 30)) {
      throw new RangeError('The random reminder must be between 08:00 and 22:00 IST and at least 30 minutes from a fixed reminder.');
    }
    return [...fixed, { id: 'random', label: 'Random time', minute }].sort((a, b) => a.minute - b.minute).map(slot => ({ ...slot, time: `${String(Math.floor(slot.minute / 60)).padStart(2, '0')}:${String(slot.minute % 60).padStart(2, '0')}` }));
  }
  function reminderSlotIsDue(slotMinute, currentMinute, graceMinutes = 5) {
    return Number.isInteger(slotMinute) && Number.isInteger(currentMinute) && currentMinute >= slotMinute && currentMinute <= slotMinute + graceMinutes;
  }
  function formatDueDateTime(date, time = '09:00') {
    const due = dueTimestamp(date, time);
    if (!due) return 'Date/time not set';
    const dateText = new Intl.DateTimeFormat('en-IN', { timeZone: TIME_ZONE, day: '2-digit', month: 'short', year: 'numeric' }).format(due);
    return `${dateText} · ${time} IST`;
  }
  function validatePlan(input) {
    const data = input || {};
    const term = Number(data.term);
    if (!Number.isInteger(term) || term < 1) return { valid: false, field: 'term', message: 'Enter the total number of monthly EMIs as a whole number (at least 1).' };
    const paid = data.paid === '' || data.paid == null ? 0 : Number(data.paid);
    if (!Number.isInteger(paid) || paid < 0) return { valid: false, field: 'paid', message: 'EMIs already paid must be a whole-number count, such as 0, 1, or 2.' };
    if (paid > term) return { valid: false, field: 'paid', message: `You entered ${paid} paid EMIs, but this plan has only ${term}. Enter the number of installments, not a rupee amount.` };
    const emi = Number(data.emi);
    if (!Number.isFinite(emi) || emi <= 0) return { valid: false, field: 'emi', message: 'Enter a monthly EMI amount greater than ₹0.' };
    const balance = data.balance === '' || data.balance == null ? 0 : Number(data.balance);
    if (!Number.isFinite(balance) || balance < 0) return { valid: false, field: 'balance', message: 'Outstanding principal must be ₹0 or more.' };
    const apr = data.apr === '' || data.apr == null ? 0 : Number(data.apr);
    if (!Number.isFinite(apr) || apr < 0) return { valid: false, field: 'apr', message: 'Annual interest rate must be 0% or more.' };
    if (!String(data.productId || '').trim()) return { valid: false, field: 'productId', message: 'Choose the product linked to this EMI plan.' };
    if (!String(data.lender || '').trim()) return { valid: false, field: 'lender', message: 'Enter the lender or payment provider.' };
    const firstDue = String(data.next || ''), dateParts = firstDue.split('-').map(Number), parsedDate = new Date(dateParts[0], dateParts[1] - 1, dateParts[2]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(firstDue) || parsedDate.getFullYear() !== dateParts[0] || parsedDate.getMonth() !== dateParts[1] - 1 || parsedDate.getDate() !== dateParts[2]) return { valid: false, field: 'next', message: 'Choose a valid date for the next EMI.' };
    const nextTime = String(data.nextTime || '');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(nextTime)) return { valid: false, field: 'nextTime', message: 'Choose the EMI due time.' };
    return { valid: true, values: { term, paid, emi, balance, apr, firstDue, dueDay: Number(firstDue.slice(-2)), nextTime } };
  }
  function calculateMonthlyEMI(principal, annualRate, months) {
    const amount=Number(principal), rate=Number(annualRate), count=Number(months);
    if(!Number.isFinite(amount)||!Number.isFinite(rate)||!Number.isFinite(count)||amount<=0||rate<0||count<1)return 0;
    const monthlyRate=rate/1200;
    if(monthlyRate===0)return amount/count;
    const growth=Math.pow(1+monthlyRate,count),payment=amount*monthlyRate*growth/(growth-1);
    return Number.isFinite(payment)?payment:0;
  }
  const api = { validatePlan, calculateMonthlyEMI, indiaDate, indiaTime, dueTimestamp, daysUntilIndiaDate, emiDueStatus, dailyReminderSlots, reminderSlotIsDue, formatDueDateTime, timeZone: TIME_ZONE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MyVaultEMI = api;
})(typeof globalThis === 'object' ? globalThis : this);
