'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validatePlan, calculateMonthlyEMI, indiaDate, indiaTime, dueTimestamp, daysUntilIndiaDate, emiDueStatus, dailyReminderSlots, reminderSlotIsDue, formatDueDateTime } = require('../emi-validation');

const goodPlan={productId:'phone-1',lender:'SBI',emi:'5000',balance:'55000',apr:'12',term:'10',paid:'0',next:'2026-12-02',nextTime:'13:40'};

test('EMI plan accepts a valid ten-month plan and normalizes numeric values',()=>{
  const result=validatePlan(goodPlan);
  assert.equal(result.valid,true);
  assert.deepEqual(result.values,{term:10,paid:0,emi:5000,balance:55000,apr:12,firstDue:'2026-12-02',dueDay:2,nextTime:'13:40'});
  assert.equal(validatePlan({...goodPlan,paid:''}).values.paid,0,'an empty paid count defaults to zero');
  assert.equal(validatePlan({...goodPlan,paid:'10'}).values.paid,10,'all installments may be marked paid');
});

test('EMI count validation clearly rejects a rupee amount in the paid-count field',()=>{
  const result=validatePlan({...goodPlan,paid:'5000'});
  assert.equal(result.valid,false);
  assert.equal(result.field,'paid');
  assert.match(result.message,/not a rupee amount/);
  assert.match(result.message,/only 10/);
});

test('EMI plan rejects invalid tenure, fractional counts, and invalid payment dates',()=>{
  assert.equal(validatePlan({...goodPlan,term:'0'}).field,'term');
  assert.equal(validatePlan({...goodPlan,term:'10.5'}).field,'term');
  assert.equal(validatePlan({...goodPlan,paid:'1.5'}).field,'paid');
  assert.equal(validatePlan({...goodPlan,paid:'11'}).field,'paid');
  assert.equal(validatePlan({...goodPlan,next:'2026-02-31'}).field,'next');
  assert.equal(validatePlan({...goodPlan,nextTime:'25:90'}).field,'nextTime');
  assert.equal(validatePlan({...goodPlan,emi:'0'}).field,'emi');
});

test('EMI calculator handles reducing-balance and zero-interest plans',()=>{
  assert.ok(Math.abs(calculateMonthlyEMI(55000,12,10)-5807.01)<0.02);
  assert.equal(calculateMonthlyEMI(55000,0,10),5500);
  assert.equal(calculateMonthlyEMI(0,12,10),0);
  assert.equal(calculateMonthlyEMI(55000,-1,10),0);
});

test('EMI dates and times consistently use India Standard Time',()=>{
  assert.equal(indiaDate(new Date('2026-12-01T18:45:00.000Z')),'2026-12-02');
  assert.equal(indiaTime(new Date('2026-12-01T03:10:00.000Z')),'08:40');
  assert.equal(dueTimestamp('2026-12-02','09:00').toISOString(),'2026-12-02T03:30:00.000Z');
  assert.equal(daysUntilIndiaDate('2026-12-02',new Date('2026-12-01T18:45:00.000Z')),0);
  assert.equal(daysUntilIndiaDate('2026-12-03',new Date('2026-12-01T18:45:00.000Z')),1);
  assert.deepEqual(emiDueStatus('2026-12-02','09:00',new Date('2026-12-02T02:00:00.000Z')),{status:'due today',days:0});
  assert.deepEqual(emiDueStatus('2026-12-02','09:00',new Date('2026-12-02T04:00:00.000Z')),{status:'overdue',days:0});
  assert.deepEqual(emiDueStatus('2026-12-03','09:00',new Date('2026-12-01T18:45:00.000Z')),{status:'due tomorrow',days:1});
  assert.equal(formatDueDateTime('2026-12-30','09:00'),'30 Dec 2026 · 09:00 IST');
});

test('expiry reminders have four fixed IST slots and one separate random slot',()=>{
  const slots=dailyReminderSlots(670);
  assert.deepEqual(slots.map(x=>x.time),['09:00','11:10','13:00','17:00','21:00']);
  assert.deepEqual(slots.map(x=>x.id),['morning','random','afternoon','evening','night']);
  assert.throws(()=>dailyReminderSlots(540),/at least 30 minutes/);
  assert.equal(reminderSlotIsDue(540,540),true);
  assert.equal(reminderSlotIsDue(540,545),true);
  assert.equal(reminderSlotIsDue(540,546),false);
});
