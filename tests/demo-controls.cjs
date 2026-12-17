// Run like dialog-focus.cjs, against a local preview of site/.
const assert = require('node:assert/strict');
const {chromium, webkit} = require('playwright-core');
const url = new URL(process.argv[2]);
assert(['localhost', '127.0.0.1'].includes(url.hostname));

async function check(browser) {
  const page = await browser.newPage({viewport:{width:412,height:823}, reducedMotion:'reduce'});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(4000);
  await page.goto(url.href);
  const press = key => page.keyboard.press(key);
  for (const role of ['banner','main']) assert.equal(await page.getByRole(role).count(), 1, role);
  assert.equal(await page.getByRole('heading',{level:1,name:'Dashnote'}).count(),1);
  assert.equal(await page.getByRole('navigation', {name:'Chapters'}).count(), 1);
  const album = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(r => r.name.endsWith('/album-home.jpg')).map(r => r.initiatorType));
  assert.deepEqual(album, ['link']);
  const ids = await page.locator('#grid .card[data-n]').evaluateAll(links => links.map(a => +a.dataset.n));
  let checked = 0;
  for (const id of ids) {
    await page.locator('#grid .card[data-n="'+id+'"]').press('Enter');
    const sheet = page.locator('#sheet2');
    await sheet.waitFor();
    for (const side of ['a','b']) {
      const tab = sheet.locator('#seg4 button[data-v="'+side+'"]');
      if (side==='b' && !await tab.count()) continue;
      if (side==='b') await tab.press('Enter');
      if (await tab.count()) assert.equal(await tab.getAttribute('aria-pressed'), 'true');
      const panel = sheet.locator('.cs.'+side);
      // Walk the real tab order. Radio groups have one tab stop and use arrow keys inside.
      const buttons = panel.locator('button, input, summary, [tabindex]:not(iframe), [role=radio], [role=switch], [role=slider], [data-dn-bloom]');
      const stops = await buttons.evaluateAll(els => els.map((el,i) =>
        !el.disabled && !el.matches('[role=radio][aria-checked=false],input[type=radio]:not(:checked)') ? i : -1).filter(i=>i>=0));
      const seen = new Set();
      for (let step=0; step<80 && seen.size<stops.length; step++) {
        await press('Tab');
        const i = await buttons.evaluateAll(els => els.indexOf(document.activeElement));
        if(i<0 || seen.has(i)) continue;
        const el = buttons.nth(i);
        const ax = await el.ariaSnapshot();
        if(await el.evaluate(node => node.matches('summary'))) assert.match(ax,/2 destinations/);
        else assert.match(ax, /^- (button|switch|radio|slider|option) ".+?"/i, id+side+' '+i+' '+ax);
        seen.add(i);
      }
      assert.deepEqual([...seen].sort((a,b)=>a-b), stops, 'Tab stops '+id+side);
      checked += seen.size;
      async function change(selector, attr, key='Enter', index=0) {
        const el = panel.locator(selector).nth(index);
        const value = () => attr ? el.getAttribute(attr) : panel.locator('.dp-value,.dp-number').textContent();
        const before = await value();
        assert.notEqual(before, null, selector);
        await el.press(key);
        assert.notEqual(await value(), before, id+side+' '+selector+' '+key);
      }
      if (side==='a') {
        if(id===2) await change('.opt','aria-pressed','Space',1);
        if(id===3) {
          await change('.ic button','aria-pressed','Enter',1);
          await change('.sub button','aria-pressed','Space');
        }
        if(id===5 || id===7) await change('[role=switch]','aria-checked','Space');
        if(id===6 || id===15) await change('.dn-tile','aria-pressed');
        if(id===7) await change('.seg i','aria-pressed');
        if(id===8 || id===9 || id===21) {
          const el=panel.locator('[data-dn-bloom]').first();
          await el.press('Space');
          assert.equal(await el.locator('.dn-bloom').count(),1);
        }
        if(id===12) { await change('.dp-k i',null); await change('.dp-x',null,'Space'); }
        if(id===13) {
          const details=panel.locator('details');
          await details.locator('summary').press('Enter');
          assert.equal(await details.evaluate(el=>el.open),false);
        }
        if(id===14 || id===16) await change('.vehicle-segment button','aria-pressed','Space',id===14?0:1);
        if(id===16) assert.match(await panel.locator('.eu-chart').getAttribute('aria-label'), /100 km.*18\.6/);
        if(id===24) await change('.mp-play','aria-label');
        if(id===25) {
          await panel.locator('.cb-ans').press('Enter');
          assert.equal(await panel.locator('.cb-end:focus').count(),1);
          await change('[data-act=mute]','aria-pressed','Space');
          await change('[data-act=dev]','aria-pressed');
          await panel.locator('.cb-end').press('Enter');
          assert.equal(await sheet.locator('#sheet-close:focus').count(),1);
        }
        if(id===26) {
          await change('.sc-d','aria-pressed');
          await change('.sc-sw','aria-pressed','Space');
          assert.equal(await panel.locator('.sc-ft button:disabled').count(),8);
        }
        if(id===27) await change('.db-seg button','aria-pressed','Space',1);
        if([24,27,28,29].includes(id)) await change('[role=slider]','aria-valuenow','ArrowRight');
        if(id===30) await change('[role=option]','aria-selected','ArrowDown');
      } else {
        if(id===2 || id===7) await change('[role=radio]','aria-checked','ArrowRight',id===7?3:0);
        if([5,7,15].includes(id)) await change('[role=switch]','aria-checked','Space');
        if(id===12) await change('.dp-key',null);
        if(id===14) {
          await panel.locator('input:checked').press('ArrowRight');
          assert.equal(await panel.locator('input:checked').getAttribute('value'),'right');
        }
        if(id===16) await change('.eub-seg button','aria-pressed','Space',1);
      }
      assert.equal(url.origin+'/?'+String(id).padStart(3,'0'), page.url());
    }
    await press('Escape');
    await sheet.waitFor({state:'hidden'});
  }
  assert.deepEqual(errors, []);
  console.log(ids.length,'entries,',checked,'named keyboard stops checked');
}
(async()=>{
  const browser = process.env.BROWSER==='webkit' ? await webkit.launch() : await chromium.launch({channel:'chrome'});
  try { await check(browser); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
