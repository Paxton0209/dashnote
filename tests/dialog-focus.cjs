// Run against a local static server for site/ with playwright-core and Chrome available.
// Pass the server URL as the first argument. Set BROWSER=webkit to check WebKit.
const assert = require('node:assert/strict');
const {chromium, webkit} = require('playwright-core');
const url = new URL(process.argv[2]);
assert(['localhost', '127.0.0.1'].includes(url.hostname), 'Use a local preview');

async function check(browser, width) {
  const page = await browser.newPage({
    viewport: {width, height: width === 412 ? 823 : 960},
    reducedMotion: 'reduce'
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const theme = width === 412 ? 'light' : 'dark';
  await page.addInitScript(t => {
    if (window === window.top && location.protocol === 'http:') localStorage.setItem('dn:theme', t);
  }, theme);
  const images = new Set();
  page.on('request', request => {
    const file = new URL(request.url()).pathname.split('/').pop();
    if (/^(dms-bust|steer-hands)-(light|dark)\.(png|avif)$/.test(file)) images.add(file);
  });
  // Browsers that decode AVIF never fetch the PNG fallback.
  const themedImages = t => ['dms-bust-'+t+'.avif', 'steer-hands-'+t+'.avif'];
  const loaded = themedImages(theme).map(file => page.waitForResponse(r => r.url().endsWith('/'+file) && r.ok()));
  await page.goto(url.href);
  // Covers load these pictures only near the viewport: both sit within reach at 1440 px,
  // and below the fold at 412 px until the reader scrolls to them.
  if (width === 412) {
    await page.waitForLoadState('networkidle');
    assert.deepEqual(images, new Set(), 'Covers below the fold must not load their pictures');
    for (const fig of await page.locator('#grid .thumb.cov').filter({has: page.locator('.da-fig,.ho-fig')}).all())
      await fig.scrollIntoViewIfNeeded();
  }
  await Promise.all(loaded);
  if (width === 412) await page.evaluate(() => scrollTo(0, 0));
  assert.deepEqual(images, new Set(themedImages(theme)), 'Unexpected cold-start images');
  const other = theme === 'light' ? 'dark' : 'light';
  await Promise.all([
    ...themedImages(other).map(file => page.waitForResponse(r => r.url().endsWith('/'+file) && r.ok())),
    page.locator('#theme').click()
  ]);
  assert.equal(images.size, 4, 'Missing theme assets after switching');
  const cards = page.locator('#grid .card[data-n]');
  const ids = await cards.evaluateAll(links => links.map(el => el.dataset.n));
  assert(ids.length > 0);
  const dialog = page.locator('#sheet2');
  const press = key => page.keyboard.press(key);
  const close = async card => {
    await press('Escape');
    await dialog.waitFor({state: 'hidden'});
    assert(await card.evaluate(el => el === document.activeElement), 'Escape must restore the opener');
  };
  const inside = () => dialog.evaluate(el => el.contains(document.activeElement));
  const named = async () => {
    const title = await dialog.locator('.dname').innerText();
    const name = title.trim().replace(/\s+/g, ' ');
    assert.equal(await page.getByRole('dialog', {name, exact: true}).count(), 1, name);
  };
  // Exercise the longest label by character count (013) and rendered width (026).
  if (width === 412) {
    for (const w of [375,390,430]) {
      await page.setViewportSize({width:w, height:844});
      for (const id of ['1','13','26']) {
        const card = page.locator('#grid .card[data-n="'+id+'"]');
        await card.press('Enter');
        await dialog.waitFor();
        await named();
        const header = await dialog.locator('.dtop').evaluate(bar => {
          const text = bar.querySelector('.dname-text');
          const number = bar.querySelector('.mono');
          const a = text.getBoundingClientRect(), b = number.getBoundingClientRect();
          return {
            height:bar.offsetHeight, number:number.textContent,
            inRow:a.right <= b.left && Math.abs(a.top-b.top) < 4 &&
              b.right <= bar.querySelector('.act').getBoundingClientRect().left,
            clipped:number.scrollWidth > number.clientWidth,
            overflow:getComputedStyle(text).textOverflow,
            wraps:getComputedStyle(text).whiteSpace !== 'nowrap'
          };
        });
        assert.deepEqual(header, {height:34, number:id.padStart(3,'0'), inRow:true,
          clipped:false, overflow:'ellipsis', wraps:false}, 'Header '+id+' at '+w);
        await close(card);
      }
    }
    await page.setViewportSize({width, height:823});
  }
  for (const id of ids) {
    const card = page.locator('#grid .card[data-n="'+id+'"]');
    await card.focus();
    await press('Tab');
    assert(!await card.evaluate(el => el.contains(document.activeElement)), 'Preview took focus '+id);
    await card.focus();
    await press('Enter');
    await dialog.waitFor();
    await named();
    const closeButton = dialog.getByRole('button', {name:'Close details', exact:true});
    const bounds = await closeButton.boundingBox();
    assert(bounds && bounds.width >= 44 && bounds.height >= 44 &&
      bounds.x >= 0 && bounds.x + bounds.width <= width, 'Close target '+id);
    assert(await inside(), 'Initial focus '+id);
    await press('Shift+Tab');
    assert(await inside(), 'Initial reverse Tab '+id);
    const last = await page.evaluateHandle(() => document.activeElement);
    await press('Tab');
    const first = await page.evaluateHandle(() => document.activeElement);
    assert(await inside() && await first.evaluate((el,end) => el !== end, last), 'Wrap forward '+id);
    await press('Shift+Tab');
    assert(await last.evaluate(el => el === document.activeElement), 'Wrap backward '+id);
    await press('Tab');
    for (let steps=0;;steps++) {
      assert(steps < 80, 'Cycle did not return '+id);
      await press('Tab');
      assert(await inside(), 'Tab left dialog '+id);
      if (await first.evaluate(el => el === document.activeElement)) break;
    }
    await first.dispose();
    await last.dispose();
    if (id === '24' || id === '26') {
      const media = id === '24';
      const control = dialog.locator(media ? '.cs.a .mp-play' : '.cs.a .sc-sw');
      const attr = media ? 'aria-label' : 'aria-pressed';
      const initial = await control.getAttribute(attr);
      await control.focus();
      await press('Enter');
      assert.notEqual(await control.getAttribute(attr), initial, 'Inactive demo '+id);
    }
    if (id === '1') {
      await press('ArrowRight');
      assert.equal(new URL(page.url()).search, '?002');
      assert(await inside());
      await named();
    }
    await close(card);
  }
  const player = page.locator('#grid .card[data-n="24"]');
  const closeButton = dialog.getByRole('button', {name:'Close details', exact:true});
  const closeState = () => closeButton.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return {
      shown:getComputedStyle(el).opacity === '1',
      hit:el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)),
      keyboard:el.matches(':focus-visible')
    };
  });
  for (const w of [width, width === 412 ? 620 : 621]) {
    await page.setViewportSize({width:w,height:900});
    await player.click();
    await named();
    // No visible close icon at any width: the backdrop and Esc close the sheet.
    assert.deepEqual(await closeState(), {shown:false,hit:false,keyboard:false}, 'Pointer '+w);
    const target = await closeButton.boundingBox();
    await page.mouse.move(target.x+22,target.y+22);
    assert.deepEqual(await closeState(), {shown:false,hit:false,keyboard:false}, 'Hover '+w);
    await page.mouse.click(8,8);
    await dialog.waitFor({state:'hidden'});
    assert(await player.evaluate(el => el === document.activeElement));
    await player.press('Enter');
    const switcher = dialog.locator('#seg4');
    const original = await switcher.boundingBox();
    for (let step=0; step<3; step++) await press('Tab');
    assert.deepEqual(await closeState(), {shown:true,hit:true,keyboard:true}, 'Keyboard '+w);
    assert.deepEqual(await switcher.boundingBox(), original, 'Comparison switch moved '+w);
    await press('Shift+Tab');
    assert.deepEqual(await closeState(), {shown:false,hit:false,keyboard:false}, 'Blur '+w);
    await press('Tab');
    await press('Enter');
    await dialog.waitFor({state:'hidden'});
    assert(await player.evaluate(el => el === document.activeElement));
  }
  await page.setViewportSize({width,height:width === 412 ? 823 : 960});
  if (width === 1440) {
    const call = page.locator('#grid .card[data-n="25"]');
    await call.press('Enter');
    await dialog.locator('.cs.a .cb-ans').press('Enter');
    await dialog.locator('.cs.a .cb-end').press('Enter');
    assert(await inside());
    assert.deepEqual(await closeState(), {shown:false,hit:false,keyboard:false});
    await close(call);
  }
  await page.goto(new URL('?024', url).href);
  await dialog.waitFor();
  await named();
  await close(player);
  assert.deepEqual(errors, []);
  console.log(width, ids.length, 'cards passed, including route change, demo controls and direct entry');
  await page.close();
}

(async () => {
  const browser = process.env.BROWSER === 'webkit' ? await webkit.launch() : await chromium.launch({channel:'chrome'});
  try {
    for (const width of [412,1440]) await check(browser, width);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
