/**
 * tests/v44-regressions.test.mjs — اختبارات انحدار شاملة لإصلاحات v4.4
 * تغطي: إيقاف الارتعاش (P0)، كاسر حلقة التعارضات، استقرار الترجمة التلقائية،
 * عزل الأقواس (Gemini)، أيقونات Material/Google (NotebookLM/AI Studio)،
 * قوائم مستودعات GitHub، الجداول والقوائم العمودية، Shadow DOM، وتوقيع DSH.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDom, loadLibs, loadContentScript, setupExtension, waitFor } from './helpers.mjs';
import { readSource } from './read-source.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function sendToContent(listeners, message) {
  return new Promise((resolveMsg) => {
    let settled = false;
    const finish = (resp) => {
      if (settled) return;
      settled = true;
      resolveMsg(resp);
    };
    for (const fn of listeners) {
      const keepOpen = fn(message, {}, finish);
      if (keepOpen === true) return;
    }
    setTimeout(() => finish(undefined), 50);
  });
}

async function setupWithListeners(html, opts = {}) {
  const { dom, window } = createDom(html, opts);
  const listeners = [];
  const origAdd = window.chrome.runtime.onMessage.addListener.bind(window.chrome.runtime.onMessage);
  window.chrome.runtime.onMessage.addListener = (fn) => {
    listeners.push(fn);
    return origAdd(fn);
  };
  loadLibs(window);
  loadContentScript(window);
  await new Promise((r) => setTimeout(r, 80));
  return { dom, window, listeners };
}

test('P0: selfHealInjectedStyles لا يحذف ويعيد حقن #fluent-rtl-font-style طالما هو موجود', async () => {
  const html = `<html><head></head><body><main><p>${'مرحبا بكم في عالم الويب العربي الفصيح. '.repeat(6)}</p></main></body></html>`;
  const env = await setupExtension(html, { url: 'https://example.org/article' });
  const { dom, window } = env;

  await waitFor(() => !!window.document.getElementById('fluent-rtl-font-style'), 1200);
  const initialStyleEl = window.document.getElementById('fluent-rtl-font-style');
  let removeOrAddCount = 0;
  const headObs = new window.MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const n of [...m.addedNodes, ...m.removedNodes]) {
        if (n.id === 'fluent-rtl-font-style') removeOrAddCount++;
      }
    }
  });
  headObs.observe(window.document.head, { childList: true });

  // محاكاة بث عشرات العناصر الجديدة (كما في DeepSeek/Perplexity)
  for (let i = 0; i < 6; i++) {
    const p = window.document.createElement('p');
    p.textContent = `فقرة جديدة رقم ${i} تحتوي على نص عربي كافٍ للتفعيل.`;
    window.document.querySelector('main').appendChild(p);
    await new Promise((r) => setTimeout(r, 20));
  }
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(removeOrAddCount, 0, 'يجب ألا يُحذف ويُعاد حقن وسم الخط بلا داعٍ');
  assert.equal(window.document.getElementById('fluent-rtl-font-style'), initialStyleEl);

  // وعند حذفه فعلياً يجب أن يعيد selfHeal حقنه
  initialStyleEl.remove();
  const extra = window.document.createElement('p');
  extra.textContent = 'عنصر بعد حذف الوسم لإطلاق المراقب وإعادة الحقن.';
  window.document.querySelector('main').appendChild(extra);
  await waitFor(() => !!window.document.getElementById('fluent-rtl-font-style'), 1000);
  assert.ok(window.document.getElementById('fluent-rtl-font-style'));

  headObs.disconnect();
  dom.window.close();
});

test('P0: تغيّر class/style على html لا يمسح RTL، وبقاء Edge [_msthash] بعد إزالة _mstmutation يحافظ على RTL', async () => {
  const html = `<html><body><main>
    <p _msthash="101">هذه فقرة مترجمة عبر متصفح إيدج إلى اللغة العربية بشكل كامل وواضح.</p>
    <p _msthash="102">فقرة ثانية لضمان تجاوز عتبة الكشف العربي بعد الترجمة التلقائية.</p>
  </main></body></html>`;
  const env = await setupExtension(html, { url: 'https://perplexity.ai/search/test' });
  const { dom, window } = env;

  const p1 = window.document.querySelector('p[_msthash="101"]');
  await waitFor(() => p1.getAttribute('dir') === 'rtl', 1000);

  // محاكاة تغيّر class مثل hydrated-ui على html + إزالة _mstmutation
  window.document.documentElement.setAttribute('_mstmutation', '1');
  window.document.documentElement.classList.add('hydrated-ui');
  await new Promise((r) => setTimeout(r, 60));
  window.document.documentElement.removeAttribute('_mstmutation');
  await new Promise((r) => setTimeout(r, 80));

  assert.equal(p1.getAttribute('dir'), 'rtl', 'يجب بقاء RTL عند بقاء [_msthash]');
  assert.equal(window.FluentRTL.detector.isPageTranslated(), true);
  dom.window.close();
});

test('P0: كاسر حلقة التعارض يوقف الحرب بعد 3 ارتدادات متسارعة ويسجل العدد في Doctor', async () => {
  const html = `<html><body><main>
    <p id="battle">هذا النص العربي يخوض تعارضاً متكرراً مع إطار الصفحة الخارجي.</p>
    <p id="normal">فقرة عربية سليمة لا تعاني من أي تعارض مع الإضافة.</p>
  </main></body></html>`;
  const { dom, window, listeners } = await setupWithListeners(html, { url: 'https://example.net/battle' });

  const battle = window.document.getElementById('battle');
  const normal = window.document.getElementById('normal');
  await waitFor(() => battle.getAttribute('dir') === 'rtl' && normal.getAttribute('dir') === 'rtl', 1200);

  // 4 دورات متلاحقة يعيد فيها التطبيق dir="ltr" بعد استجابة المراقب حتى ينفصل القاطع عند 3 تعارضات
  for (let i = 0; i < 4; i++) {
    battle.setAttribute('dir', 'ltr');
    if (i < 2) {
      await waitFor(() => battle.getAttribute('dir') === 'rtl' || battle.hasAttribute('data-fluent-rtl-conflict'), 1000);
    } else {
      await waitFor(() => battle.hasAttribute('data-fluent-rtl-conflict'), 1000);
    }
    if (battle.hasAttribute('data-fluent-rtl-conflict')) break;
  }

  await waitFor(() => battle.hasAttribute('data-fluent-rtl-conflict'), 1000);
  assert.equal(battle.getAttribute('data-fluent-rtl-conflict'), 'true');

  const doctorReport = await sendToContent(listeners, { type: 'fluent-rtl-doctor' });
  assert.ok(doctorReport && doctorReport.conflictCount >= 1, `المتوقع conflictCount >= 1، وصل ${doctorReport?.conflictCount}`);

  // ورسالة fluent-rtl-reapply تعيد معالجة الفقرات السليمة وتحافظ على حماية العنصر المتعارض
  normal.removeAttribute('dir');
  normal.removeAttribute('data-fluent-rtl-dir');
  const reapply = await sendToContent(listeners, { type: 'fluent-rtl-reapply' });
  assert.equal(reapply.active, true);
  assert.ok(reapply.processedCount >= 1);
  assert.equal(normal.getAttribute('dir'), 'rtl');
  dom.window.close();
});

test('P0: تحديث النص داخل span فرعي يعيد تقييم الفقرة الأب (refreshParentBlock) بدون وسم span داخلياً', async () => {
  const html = `<html><body><main>
    <p id="seed">فقرة تمهيدية عربية لتنشيط الإضافة على الصفحة بشكل طبيعي.</p>
    <p id="late"><span id="inner">Loading...</span></p>
  </main></body></html>`;
  const { dom, window } = await setupWithListeners(html, { url: 'https://example.org/stream' });
  await waitFor(() => window.document.getElementById('seed').getAttribute('dir') === 'rtl', 1200);

  const late = window.document.getElementById('late');
  const inner = window.document.getElementById('inner');
  inner.textContent = 'تم استلام الإجابة العربية الكاملة عبر تحديث متدفق للنص داخل العنصر الفرعي!';

  await waitFor(() => late.getAttribute('dir') === 'rtl', 1200);
  assert.equal(inner.hasAttribute('data-fluent-rtl-dir'), false, 'لا يجوز وسم span الفرعي بسمة RTL منفصلة');
  dom.window.close();
});

test('P0: Gemini / النصوص المختلطة لا تقسم الأقواس عبر span، وتستخدم isolate بدل embed', () => {
  const html = `<html><body><main>
    <p id="gemini-p">ربما لأن الخصائص المنطقية (<span id="hl" class="code-span">Logical Properties</span>) متداخلة في السطر.</p>
  </main></body></html>`;
  const { dom, window } = createDom(html);
  const FluentRTL = loadLibs(window);
  FluentRTL.bidiFix.apply(window.document);

  const p = window.document.getElementById('gemini-p');
  const hl = window.document.getElementById('hl');
  assert.equal(p.getAttribute('dir'), 'rtl');
  assert.equal(hl.hasAttribute('data-fluent-rtl-dir'), false, 'يجب عدم تطبيق dir مستقل على span داخل الفقرة');
  assert.equal(hl.getAttribute('dir'), null);

  const baseCss = readSource('styles/base.css');
  const fixesCss = readSource('styles/fixes.css');
  assert.equal(baseCss.includes('unicode-bidi: embed'), false, 'base.css يجب ألا يحتوي unicode-bidi: embed');
  assert.equal(fixesCss.includes('unicode-bidi: embed'), false, 'fixes.css يجب ألا يحتوي unicode-bidi: embed');
  assert.match(baseCss, /unicode-bidi:\s*isolate/);
  dom.window.close();
});

test('P0: protection.css لا تفرض monospace !important على Material/Google/Luminous Icons', () => {
  const protCss = readSource('styles/protection.css');
  assert.equal(/font-family:[^;]*monospace\s*!important/i.test(protCss), false, 'يحظر فرض monospace على الأيقونات');
  assert.match(protCss, /\.google-symbols/);
  assert.match(protCss, /\.luminous-icon/);
  assert.match(protCss, /mat-icon/);
});

test('P1: قوائم مستودعات GitHub لا تُقلب، بينما القوائم العربية والقوائم العمودية والجداول تُعالج صحيحاً', () => {
  const html = `<html><body><main>
    <div id="user-repositories-list">
      <ul id="gh-ul">
        <li><h3><a href="/u/Arab-Writer">Arab-Writer</a></h3><p>Arabic prose toolkit</p></li>
        <li><h3><a href="/u/ScenePure">ScenePure</a></h3><p>أداة عربية لتنظيم المشاهد</p></li>
        <li><h3><a href="/u/DevTools">DevTools</a></h3><p>CLI helpers</p></li>
      </ul>
    </div>
    <ul id="ar-ul">
      <li>الميزة الأولى باللغة العربية</li>
      <li>الميزة الثانية باللغة العربية</li>
      <li>Feature three mixed</li>
    </ul>
    <ol id="flex-ol" style="display: flex; flex-direction: column;">
      <li>الخطوة الأولى في القائمة العمودية</li>
      <li>الخطوة الثانية في القائمة العمودية</li>
    </ol>
    <table id="ar-tbl">
      <thead><tr><th class="text-left">الخاصية</th><th>القيمة</th></tr></thead>
      <tbody><tr><td>اتجاه النص</td><td>من اليمين لليسار</td></tr></tbody>
    </table>
  </main></body></html>`;
  const { dom, window } = createDom(html, { url: 'https://github.com/SMSMy?tab=repositories' });
  const FluentRTL = loadLibs(window);
  FluentRTL.bidiFix.apply(window.document);

  assert.notEqual(window.document.getElementById('gh-ul').getAttribute('dir'), 'rtl', 'يجب ألا تنقلب قائمة مستودعات GitHub');
  assert.equal(window.document.getElementById('ar-ul').getAttribute('dir'), 'rtl', 'القائمة العربية الصرفة تنقلب لـ RTL');
  assert.equal(window.document.getElementById('flex-ol').getAttribute('dir'), 'rtl', 'القائمة العمودية flex-direction: column يجب دعمها');
  assert.equal(window.document.getElementById('ar-tbl').getAttribute('dir'), 'rtl', 'الجدول العربي ينقلب لـ RTL');
  dom.window.close();
});

test('Detector & TransitionGuard & ShadowDOM: تجاهل script/code وإزالة قفل الخلفية وتنظيف Shadow DOM', async () => {
  const html = `<html><body>
    <main>
      <p>محتوى عربي حقيقي مرئي للمستخدم.</p>
      <script>const lotsOfEnglishCode = "hello world repeated many times";</script>
      <pre><code>${'function noop() { return 123; }\n'.repeat(15)}</code></pre>
      <div id="host"></div>
    </main>
  </body></html>`;
  const { dom, window } = createDom(html);
  const FluentRTL = loadLibs(window);

  // detector يتجاهل script و pre/code عند حساب نسبة العربية
  const ratio = FluentRTL.detector.getPageArabicRatio(true);
  assert.ok(ratio > 0.5, `المتوقع تجاهل code/script وارتفاع نسبة العربية، وصل ${ratio}`);

  // transitionGuard يتجاهل التجميد في التبويب المخفي ويفك التجميد تلقائياً في المقدمة
  Object.defineProperty(window.document, 'hidden', { value: true, configurable: true });
  FluentRTL.transitionGuard.freeze();
  assert.equal(window.document.documentElement.classList.contains('fluent-rtl-freeze'), false, 'التبويب المخفي لا يُجمَّد');

  Object.defineProperty(window.document, 'hidden', { value: false, configurable: true });
  FluentRTL.transitionGuard.freeze();
  assert.equal(window.document.documentElement.classList.contains('fluent-rtl-freeze'), true);
  await waitFor(() => !window.document.documentElement.classList.contains('fluent-rtl-freeze'), 1000);
  assert.equal(window.document.documentElement.classList.contains('fluent-rtl-freeze'), false, 'safety timer يجب أن يفك التجميد');

  // Shadow DOM يحقن الستايل ويعالج المحتوى وينظفه عند revertAll
  const host = window.document.getElementById('host');
  const shadow = host.attachShadow({ mode: 'open' });
  const sp = window.document.createElement('p');
  sp.textContent = 'نص عربي داخل Shadow DOM يحتاج تصحيح الاتجاه.';
  shadow.appendChild(sp);

  FluentRTL.shadowDOMTraverser.process(shadow);
  FluentRTL.shadowDOMTraverser.observe(shadow);
  assert.ok(shadow.getElementById('fluent-rtl-shadow-style'), 'يجب حقن fluent-rtl-shadow-style');
  assert.equal(sp.getAttribute('dir'), 'rtl');

  FluentRTL.shadowDOMTraverser.revertAll();
  assert.equal(shadow.getElementById('fluent-rtl-shadow-style'), null, 'revertAll يجب أن يحذف الستايل');
  assert.equal(sp.hasAttribute('dir'), false, 'revertAll يجب أن يعكس dir');
  dom.window.close();
});

test('SiteProfiles: DSH يشترط توقيع الصفحة، applyProfile لا يكرر الحقن، وإزالة Discord من الكود والصفحة', () => {
  const html = `<html><head></head><body><main><p>صفحة محلية عامة لا علاقة لها بـ DSH.</p></main></body></html>`;
  const { dom, window } = createDom(html, { url: 'http://localhost:3000/' });
  const FluentRTL = loadLibs(window);

  const dshProfile = FluentRTL.siteProfiles.getProfile('localhost');
  assert.equal(dshProfile.id, 'dsh');
  assert.ok(dshProfile.requireSignatureSelector, 'DSH يجب أن يشترط توقيع DOM');
  assert.equal(window.document.querySelector(dshProfile.requireSignatureSelector), null);

  const gptProfile = FluentRTL.siteProfiles.getProfile('chatgpt.com');
  FluentRTL.siteProfiles.applyProfile(gptProfile);
  const firstStyle = window.document.getElementById('fluent-rtl-site-profile');
  assert.ok(firstStyle);
  FluentRTL.siteProfiles.applyProfile(gptProfile);
  assert.equal(window.document.getElementById('fluent-rtl-site-profile'), firstStyle, 'applyProfile يجب أن يكون idempotent');

  // التحقق من خلو الكود ووثائق الموقع من discord تماماً (عدا سجل التاريخ التاريخي CHANGELOG إذا ذُكر)
  for (const rel of ['lib/site-profiles.js', 'README.md', 'site/index.template.html', 'docs/index.html']) {
    const src = readSource(rel);
    assert.equal(/\bdiscord\b/i.test(src), false, `لا يجب وجود discord في ${rel}`);
  }
  dom.window.close();
});

test('Background Storage: ترحيل perSite إلى local، إبقاء sync خفيفاً، وحفظ حالة التبويب في session', async () => {
  const syncStore = {
    fluentRTLSettings: {
      enabled: true,
      autoDetect: true,
      detectionThreshold: 0.15,
      font: 'thmanyah',
      whitelist: [],
      blacklist: [],
      perSite: { 'chatgpt.com': { selectors: [{ selector: 'p', mode: 'rtl' }] } }
    }
  };
  const localStore = {};
  const sessionStore = {};
  const onMessageListeners = [];
  const noop = (_a, cb) => cb && cb();

  const sandbox = {
    console,
    Date,
    Object,
    Array,
    JSON,
    chrome: {
      runtime: {
        lastError: null,
        onInstalled: { addListener() {} },
        onMessage: { addListener(fn) { onMessageListeners.push(fn); } }
      },
      commands: { onCommand: { addListener() {} } },
      action: { setBadgeText: noop, setBadgeBackgroundColor: noop, setBadgeTextColor: noop },
      tabs: {
        query: (_q, cb) => cb && cb([]),
        sendMessage: (_id, _m, cb) => cb && cb({}),
        onActivated: { addListener() {} },
        onRemoved: { addListener() {} }
      },
      storage: {
        sync: {
          get(k, cb) { cb && cb({ [k]: syncStore[k] }); },
          set(obj, cb) { Object.assign(syncStore, obj); cb && cb(); }
        },
        local: {
          get(k, cb) { cb && cb({ [k]: localStore[k] }); },
          set(obj, cb) { Object.assign(localStore, obj); cb && cb(); }
        },
        session: {
          get(k, cb) { cb && cb({ [k]: sessionStore[k] }); },
          set(obj, cb) { Object.assign(sessionStore, obj); cb && cb(); }
        }
      }
    }
  };

  vm.runInNewContext(readSource('background.js'), sandbox);
  assert.equal(onMessageListeners.length, 1);

  const settings = await new Promise((r) => {
    onMessageListeners[0]({ type: 'fluent-rtl-get-settings' }, {}, r);
  });
  assert.ok(settings.perSite['chatgpt.com'], 'يجب استرجاع perSite المدمجة');
  assert.ok(localStore.fluentRTLPerSite['chatgpt.com'], 'يجب ترحيل perSite تلقائياً إلى chrome.storage.local');

  await new Promise((r) => {
    onMessageListeners[0]({
      type: 'fluent-rtl-save-settings',
      settings: { ...settings, perSite: { 'claude.ai': { selectors: [{ selector: 'div', mode: 'rtl' }] } } }
    }, {}, r);
  });
  assert.deepEqual(Object.keys(syncStore.fluentRTLSettings.perSite || {}), [], 'chrome.storage.sync يجب أن يبقى فارغاً من perSite');
  assert.ok(localStore.fluentRTLPerSite['claude.ai'], 'الحفظ الجديد يذهب إلى chrome.storage.local');

  onMessageListeners[0]({ type: 'fluent-rtl-status', active: true }, { tab: { id: 77 } }, () => {});
  assert.equal(sessionStore.fluentRTLTabStatus[77], true, 'حالة التبويب تُحفظ في chrome.storage.session');
});

test('Manifest & Privacy: إصدار 4.4.0 بدون خطوط otf أو MaterialSymbolsOutlined أو طلبات شبكة', () => {
  const manifest = JSON.parse(readSource('manifest.json'));
  const pkg = JSON.parse(readSource('package.json'));
  assert.equal(manifest.version, '4.4.0');
  assert.equal(pkg.version, '4.4.0');
  const war = manifest.web_accessible_resources?.[0]?.resources || [];
  assert.equal(war.some((r) => r.includes('.otf')), false, 'يجب عدم إتاحة ملفات otf غير المستخدمة');

  // فحص سياسة الخصوصية: لا طلبات شبكة في أي ملف تنفيذي
  for (const rel of ['content.js', 'background.js', 'popup/popup.js', 'shadow-patch.js', 'lib/detector.js', 'lib/bidi-fix.js', 'lib/site-profiles.js']) {
    const src = readSource(rel);
    assert.equal(/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon)\s*\(/.test(src), false, `طلب شبكة محظور في ${rel}`);
  }

  // التحقق من حزمة ZIP إذا كانت مبنية بالفعل
  const zipPath = resolve(ROOT, 'dist', 'fluent-arabic-web-4.4.0.zip');
  if (existsSync(zipPath)) {
    const listing = execFileSync('python', [
      '-c',
      'import zipfile, sys; z=zipfile.ZipFile(sys.argv[1]); print("\\n".join(z.namelist()))',
      zipPath
    ], { encoding: 'utf8' });
    assert.equal(/\.otf$/mi.test(listing), false, 'حزمة ZIP يجب ألا تحتوي ملفات .otf');
    assert.equal(/MaterialSymbolsOutlined/i.test(listing), false, 'حزمة ZIP يجب ألا تحتوي خط MaterialSymbolsOutlined');
  }
});
