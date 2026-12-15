const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../src/recipe-import.js');
const ri=global.MPRecipeImport;

test('Ukrainian text preserves groups, non-measured ingredients, independent pan size, time and temperature',()=>{
 const result=ri.parse('Пиріг\nФорма: діаметр 26 см\nПорцій: 4\nІнгредієнти\nДля тіста:\nБорошно — 150 г\n1/2 ч. л. солі\nДля крему:\n2–3 яйця\nСіль за смаком\nПриготування\n1. Змішати\n2. Випікати 25 хв при 180 °C\n3. Подати');
 assert.equal(result.title,'Пиріг');
 assert.equal(result.serves,'4');
 assert.match(result.meta.pan,/26/);
 assert.equal(ri.parse('Тісто\nВихід: 150 г').serves,'');
 assert.equal(result.ingredients.length,4);
 assert.deepEqual(result.ingredients.map(line=>[line.quantity,line.unit,line.group]),[
  ['150','г','Для тіста'],['1/2','ч. л.','Для тіста'],['','','Для крему'],['','за смаком','Для крему']
 ]);
 assert.match(result.ingredients[2].raw,/2–3/);
 assert.equal(result.steps.length,3);
 assert.equal(result.steps[1].minutes,25);
 assert.equal(result.steps[1].temperature,'180 °C');
});
test('English and Russian retain decimal commas, Unicode fractions and source order',()=>{
 const english=ri.parse('Lemon cake\n4 servings\nIngredients\n½ cup flour\n2 tbsp lemon juice\n1/4 tsp salt\nDirections\nBake at 350 °F for 35 minutes.');
 assert.equal(english.serves,'4');
 assert.deepEqual(english.ingredients.map(line=>[line.quantity,line.unit]),[['1/2','склянка'],['2','ст. л.'],['1/4','ч. л.']]);
 assert.equal(english.steps[0].temperature,'350 °F');
 const russian=ri.parse('Торт\nИнгредиенты\n1,5 кг муки\n2 столовые ложки сахара\nДля начинки:\nМолоко — 150 мл\nПриготовление\nСмешать');
 assert.deepEqual(russian.ingredients.map(line=>[line.quantity,line.unit]),[['1,5','кг'],['2','ст. л.'],['150','мл']]);
 assert.deepEqual(ri.parseIngredient('1½ cups milk').uncertain,['Мішаний дріб']);
});
test('structured input accepts Recipe graphs, nested HowToSections and 5.3 exports, and rejects invalid files',()=>{
 const json=JSON.stringify({'@graph':[{'@type':'Recipe',name:'Soup',recipeYield:'4 servings',
  recipeIngredient:['1 tsp salt'],recipeInstructions:[{'@type':'HowToSection',itemListElement:[{text:'Cook 10 minutes'}]}],prepTime:'PT1H5M'},
  {'@type':'Recipe',name:'Bread',recipeYield:'500 g'}]});
 const result=ri.fromJSON(json);
 assert.equal(result.length,2);
 assert.equal(result[0].steps[0].minutes,10);
 assert.equal(result[0].meta.prep,65);
 assert.equal(result[1].serves,'');
 assert.equal(ri.fromJSON(JSON.stringify({title:'Export',serves:4,ingredients:[{name:'Сіль',quantity:'1/2',unit:'ч. л.'}],steps:[{text:'Додати'}]}))[0].ingredients[0].quantity,'1/2');
 assert.throws(()=>ri.fromJSON('{"settings":{"recipes":[]}}'),/format/);
 assert.throws(()=>ri.fromJSON('{malformed'));
});
test('URL policy blocks non-web and internal addresses, automatic redirects and unbounded responses',async()=>{
 for(const address of ['file:///etc/passwd','http://localhost','http://127.1/','http://0x7f000001','http://[::1]/',
  'http://10.2.3.4','http://172.22.1.1','http://192.168.1.2','http://169.254.169.254','https://private.internal',
  'https://name:pass@example.org','https://recipes.example.org:3000/']){
  assert.throws(()=>ri.url(address),/url/);
 }
 const html='<h1>Recipe</h1>';
 const result=await ri.fetchPage('https://example.org/page#hash',async(address,options)=>{
  assert.equal(address,'https://example.org/page');
  assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
  return new Response(html,{headers:{'content-type':'text/html'}});
 });
 assert.equal(result.text,html);
 await assert.rejects(ri.fetchPage('https://example.org/',()=>new Response('',{headers:{'content-type':'image/png'}})),/network/);
 await assert.rejects(ri.fetchPage('https://example.org/',()=>new Response('x'.repeat(ri.maxFile+1),{headers:{'content-type':'text/html'}})),/size/);
});
test('duplicates are presented as candidates and retain independent records',()=>{
 const recipes=[{id:'a',title:'Сирний  пиріг'},{id:'b',title:'Інший рецепт',book:{import:{hash:'abc'}}}];
 assert.deepEqual(ri.duplicates({title:'сирний пиріг',hash:'abc'},recipes).map(x=>x.id),['a','b']);
 assert.equal(recipes.length,2);
});
