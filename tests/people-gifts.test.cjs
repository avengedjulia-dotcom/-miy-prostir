'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {birthday,deliveryId}=require('../src/people-gifts');
test('birthday accepts unknown leap year without storing any invented year',()=>{
 assert.deepEqual(birthday('29','2',''),{day:29,month:2,year:null});
 assert.deepEqual(birthday('29','2','2000'),{day:29,month:2,year:2000});
 assert.equal(birthday('','',''),null);
 for(const input of [['29','2','1900'],['29','2','2023'],['31','4',''],['0','1',''],['1','',''],['1','1','0000']])
  assert.equal(birthday(...input),false);
});
test('the same wish produces the same delivery identifier',()=>{
 assert.equal(deliveryId('wish-1'),'delivered-wish-1');
 assert.notEqual(deliveryId('wish-1'),deliveryId('wish-2'));
});
