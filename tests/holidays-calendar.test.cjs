'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {occurrence,nextBirthday}=require('../src/holidays-calendar');
test('February 29 remains the source and resolves on the last day of February',()=>{
 const birthday={day:29,month:2,year:null};
 for(const [year,day] of [[2027,28],[2028,29],[2029,28],[2100,28],[2400,29]])
  assert.equal(occurrence(birthday,year),year+'-02-'+day);
 assert.equal(birthday.day,29);
 assert.equal(nextBirthday(birthday,'2027-03-01'),'2028-02-29');
 assert.equal(nextBirthday(birthday,'2028-02-29'),'2028-02-29');
 assert.equal(nextBirthday(birthday,'2028-03-01'),'2029-02-28');
});
test('calendar strings preserve January 1 after December 31 without timezone conversion',()=>{
 assert.equal(nextBirthday({day:1,month:1,year:null},'2027-12-31'),'2028-01-01');
});
