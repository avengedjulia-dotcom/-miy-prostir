import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { verifyWrappedProfiles as checkProfiles } from './stage9-automations-profile.mjs';

export async function verifyWrappedProfiles(fixture) {
  const { actors:[a,b,c,d], snapshot, sync, read, house } = fixture;
  const id = 'tasks:release-sync';
  const row = () => read().find(item => item.id === id);
  const projected = actor => snapshot(actor).rows.find(item => item.id === id);
  const write = (actor, prior, title) => sync(actor, {
    id, kind:'tasks', data:{ id:'release-sync',title }, private:false, deleted:false,
    expected:prior?.revision ?? null
  });
  write(a, null, 'Зміна A');
  const first = row();
  assert.equal(first.revision, 1);
  assert.equal(projected(b).data.title, 'Зміна A');
  write(b, first, 'Зміна B');
  const second = row();
  assert.equal(second.revision, 2);
  for (const actor of [a,b,c]) {
    assert.equal(projected(actor).revision, 2);
    assert.deepEqual(projected(actor).data, second.data);
  }
  assert.equal(snapshot(d), null);
  const stable = read();
  assert.throws(() => write(a, first, 'Застаріла зміна'));
  assert.equal(write(b, first, 'Зміна B')[0].revision,second.revision);
  assert.deepEqual(read(),stable);

  // Logical rollback rehearsal in a second database within this disposable container.
  const container = process.env.MP_WISH_DB;
  assert.match(container, /^[a-f0-9]{64}$/);
  const run = (...args) => execFileSync('docker',['exec',container,...args],{encoding:'utf8'});
  const quote = value => "'"+value.replaceAll("'","''")+"'";
  const query = (db, sql) => run('psql','-v','ON_ERROR_STOP=1','-XqAt','-U','postgres','-d',db,'-c',sql);
  const items = db => JSON.parse(query(db,"select jsonb_agg(to_jsonb(t) order by household_id,id) from public.items t"));
  run('pg_dump','-U','postgres','-Fc','-f','/tmp/stage10-synthetic.dump','postgres');
  run('createdb','-U','postgres','stage10_rollback');
  run('pg_restore','--exit-on-error','-U','postgres','-d','stage10_rollback','/tmp/stage10-synthetic.dump');
  assert.deepEqual(items('stage10_rollback'),stable);
  for (const actor of [a,b,c,d]) {
    const sql = "set role authenticated; set request.jwt.claim.sub="+quote(actor)+
      "; select public.mp_finance_snapshot("+quote(house)+")::text";
    const expected = JSON.parse(query('postgres',sql).trim()||'null');
    const recovered = JSON.parse(query('stage10_rollback',sql).trim()||'null');
    assert.deepEqual(recovered,expected);
  }
  console.log('Stage 10 PostgreSQL: A→B→A revisions 1/2, stale/replay unchanged, restored '+stable.length+' exact item rows and A–D projections');
  await checkProfiles({ ...fixture, verifyReconnect:true });
  const revoked = read();
  assert.throws(() => write(b,second,'Після відкликання'));
  assert.deepEqual(read(),revoked);
  assert.equal(snapshot(b),null);
}
