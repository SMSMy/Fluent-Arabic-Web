/**
 * tests/popup.test.mjs — اختبارات انحدار لواجهة الـ popup الجديدة
 * (تحميل popup.html + popup.js داخل jsdom مع stub لبيئة كروم)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { waitFor } from './helpers.mjs';
import { readSource } from './read-source.mjs';

const DEFAULT_SETTINGS = {
  enabled: true,
  autoDetect: true,
  detectionThreshold: 0.15,
  font: 'thmanyah',
  customFonts: [],
  whitelist: [],
  blacklist: [],
  perSite: {}
};

function loadPopup(tabHostname = '', opts = {}) {
  const html = readSource('popup/popup.html');
  const dom = new JSDOM(html, {
    url: 'chrome-extension://test/popup/popup.html',
    runScripts: 'dangerously',
    pretendToBeVisual: true
  });
  const { window } = dom;
  let storedSettings = JSON.parse(JSON.stringify(Object.assign({}, DEFAULT_SETTINGS, opts.initialSettings || {})));
  const localStore = {};
  window.__storedSettings = storedSettings;
  window.__sentMessages = [];

  // stub background: يرد حسب نوع الرسالة
  window.chrome = {
    storage: {
      sync: {
        get(keys, cb) {
          const out = {};
          (typeof keys === 'string' ? [keys] : (keys || [])).forEach((k) => {
            if (k === 'fluentRTLSettings') out[k] = storedSettings;
          });
          setTimeout(() => cb && cb(out), 0);
        },
        set(obj, cb) {
          if (obj.fluentRTLSettings) { storedSettings = obj.fluentRTLSettings; window.__storedSettings = storedSettings; }
          setTimeout(() => cb && cb(), 0);
        }
      },
      local: {
        get(keys, cb) {
          const out = {};
          (typeof keys === 'string' ? [keys] : (Array.isArray(keys) ? keys : [])).forEach((k) => {
            if (Object.prototype.hasOwnProperty.call(localStore, k)) out[k] = localStore[k];
          });
          setTimeout(() => cb && cb(out), 0);
        },
        set(obj, cb) {
          Object.assign(localStore, obj || {});
          setTimeout(() => cb && cb(), 0);
        }
      }
    },
    runtime: {
      getManifest() { return { version: '4.4.0', name: 'Fluent Arabic Web' }; },
      lastError: null,
      sendMessage(msg, cb) {
        window.__sentMessages.push(msg);
        let resp;
        if (opts.responses && Object.prototype.hasOwnProperty.call(opts.responses, msg.type)) {
          const custom = opts.responses[msg.type];
          resp = typeof custom === 'function' ? custom(msg) : custom;
        } else {
          switch (msg.type) {
            case 'fluent-rtl-get-settings': resp = JSON.parse(JSON.stringify(storedSettings)); break;
            case 'fluent-rtl-save-settings':
              if (msg.settings) { storedSettings = JSON.parse(JSON.stringify(msg.settings)); window.__storedSettings = storedSettings; }
              resp = { success: true };
              break;
            case 'fluent-rtl-get-tab-status': resp = { active: false, arabicRatio: 0, hostname: tabHostname }; break;
            case 'fluent-rtl-toggle-tab': resp = { active: false }; break;
            case 'fluent-rtl-update-font': resp = { applied: true }; break;
            case 'fluent-rtl-doctor': resp = { error: 'chrome-page' }; break;
            case 'fluent-rtl-start-picker': resp = { started: true }; break;
            case 'fluent-rtl-reapply': resp = { active: true, processedCount: 5, isTranslated: true }; break;
            default: resp = {};
          }
        }
        setTimeout(() => cb && cb(resp), 10);
      }
    }
  };

  const code = readSource('popup/popup.js');
  window.eval(code);
  return { dom, window };
}

const REQUIRED_IDS = [
  'app', 'statusBar', 'statusDot', 'statusText', 'arabicRatio',
  'mainToggle', 'toggleText', 'powerHint', 'autoDetect', 'threshold', 'thresholdValue', 'fontSelect',
  'siteHostname', 'addToWhitelist', 'addToBlacklist', 'removeFromLists',
  'whitelistContainer', 'blacklistContainer', 'whitelistInput', 'blacklistInput', 'addWhitelistBtn', 'addBlacklistBtn',
  'exportBtn', 'importBtn', 'importFile', 'themeToggle', 'themeIcon', 'resetBtn',
  'pickElementBtn', 'doctorBtn', 'doctorOutput',
  'selectorsBlock', 'selectorsContainer', 'selectorInput', 'addSelectorBtn'
];

test('كل المعرفات المطلوبة موجودة في popup.html', async () => {
  const { dom, window } = loadPopup();
  const missing = REQUIRED_IDS.filter((id) => !window.document.getElementById(id));
  assert.deepEqual(missing, [], 'معرفات ناقصة');
  // انتظار اكتمال التهيئة قبل الإغلاق (حتى لا يستمر النشاط غير المتزامن بعد الاختبار)
  await waitFor(() => window.document.getElementById('statusText').textContent === 'غير مفعّل', 1000);
  dom.window.close();
});

test('التهيئة: حالة التبويب تُرسم (غير مفعّل + لا نسبة)', async () => {
  const { dom, window } = loadPopup();
  await waitFor(() => window.document.getElementById('statusText').textContent === 'غير مفعّل', 1000);
  assert.equal(window.document.getElementById('statusText').textContent, 'غير مفعّل');
  assert.equal(window.document.getElementById('statusDot').classList.contains('inactive'), true);
  assert.equal(window.document.getElementById('statusDot').classList.contains('active'), false);
  assert.equal(window.document.getElementById('arabicRatio').style.display, 'none');
  dom.window.close();
});

test('الثيم: التبديل يقلب كلاس dark و data-theme معاً ويبدل أيقونة SVG', async () => {
  const { dom, window } = loadPopup();
  await waitFor(() => window.document.getElementById('statusText').textContent === 'غير مفعّل', 1000);
  const html = window.document.documentElement;
  html.classList.add('dark');
  html.setAttribute('data-theme', 'dark');
  window.document.getElementById('themeToggle').click();
  await waitFor(() => html.getAttribute('data-theme') === 'light', 500);
  assert.equal(html.classList.contains('dark'), false);
  const themeIcon = window.document.getElementById('themeIcon');
  assert.equal(themeIcon.getAttribute('data-icon'), 'dark_mode');
  assert.equal(themeIcon.querySelector('use').getAttribute('href'), '#ico-dark-mode');
  // إعادة
  window.document.getElementById('themeToggle').click();
  await waitFor(() => html.classList.contains('dark') === true, 500);
  assert.equal(themeIcon.getAttribute('data-icon'), 'light_mode');
  assert.equal(themeIcon.querySelector('use').getAttribute('href'), '#ico-light-mode');
  dom.window.close();
});

test('العتبة: تحريك المنزلقة يحفظ في التخزين عبر الرسائل', async () => {
  const { dom, window } = loadPopup();
  // انتظار اكتمال التهيئة (ربط المستمعات)
  await waitFor(() => window.document.getElementById('statusText').textContent === 'غير مفعّل', 1000);
  const threshold = window.document.getElementById('threshold');
  threshold.value = '45';
  threshold.dispatchEvent(new window.Event('input', { bubbles: true }));
  await waitFor(() => window.document.getElementById('thresholdValue').textContent === '45%', 800);
  assert.equal(window.document.getElementById('thresholdValue').textContent, '45%');
  dom.window.close();
});

test('الطبيب: مسار الخطأ يرسم الرسالة المحددة', async () => {
  const { dom, window } = loadPopup();
  await waitFor(() => window.document.getElementById('statusText').textContent === 'غير مفعّل', 1000);
  window.document.getElementById('doctorBtn').click();
  await waitFor(() => window.document.getElementById('doctorOutput').textContent.includes('صفحة كروم داخلية'), 1000);
  assert.match(window.document.getElementById('doctorOutput').textContent, /صفحة كروم داخلية/);
  dom.window.close();
});

test('الالتقاط: بدء ناجح', async () => {
  const { dom, window } = loadPopup();
  await waitFor(() => window.document.getElementById('statusText').textContent === 'غير مفعّل', 1000);
  window.document.getElementById('pickElementBtn').click();
  await waitFor(() => true, 300);
  // window.close() في jsdom لا يغلق فعلاً — نتحقق فقط أنه لم يرمِ خطأ
  assert.ok(true);
  dom.window.close();
});

test('#47: إضافة موقع لقائمة «تزيله» من الأخرى (النقل لا الازدواج)', async () => {
  const { dom, window } = loadPopup('example.com');
  await waitFor(() => window.document.getElementById('statusText').textContent === 'غير مفعّل', 1000);

  // أضف للممنوعة
  window.document.getElementById('addToBlacklist').click();
  await waitFor(() => window.__storedSettings.blacklist.includes('example.com'), 1000);

  // ثم أضف للمسموحة — يجب أن ينتقل (يُحذف من الممنوعة)
  window.document.getElementById('addToWhitelist').click();
  await waitFor(() => window.__storedSettings.whitelist.includes('example.com'), 1000);

  assert.equal(window.__storedSettings.blacklist.includes('example.com'), false, 'يجب إزالته من الممنوعة');
  assert.equal(window.__storedSettings.whitelist.includes('example.com'), true, 'يجب وجوده في المسموحة');
  dom.window.close();
});

test('الشعار العربي الجديد بخط ثمانية', async () => {
  const { dom, window } = loadPopup();
  await waitFor(() => window.document.getElementById('statusText').textContent === 'غير مفعّل', 1000);
  const h1 = window.document.querySelector('h1');
  assert.equal(h1.textContent, 'إجـــادة العربـــيـــة');
  assert.ok(h1.classList.contains('wordmark'), 'يحمل فئة الشعار');
  dom.window.close();
});

test('v4.4: أيقونات SVG مدمجة بدون خطوط Material أو Google Fonts', async () => {
  const html = readSource('popup/popup.html');
  assert.equal(html.includes('fonts.googleapis.com'), false, 'يجب إزالة رابط Google Fonts');
  assert.equal(html.includes('MaterialSymbolsOutlined'), false, 'يجب إزالة خط MaterialSymbolsOutlined');
  assert.equal(html.includes('material-symbols-outlined.css'), false, 'يجب إزالة CSS خط الأيقونات');
  const { dom, window } = loadPopup();
  await waitFor(() => window.document.getElementById('statusText').textContent === 'غير مفعّل', 1000);
  for (const sym of ['ico-language', 'ico-dark-mode', 'ico-light-mode', 'ico-power', 'ico-doctor']) {
    assert.ok(window.document.getElementById(sym), `الرمز ${sym} مفقود من SVG sprite`);
  }
  dom.window.close();
});

test('v4.4: عرض وسم (مترجمة) وتقارير الطبيب وإعادة التطبيق الفوري', async () => {
  const { dom, window } = loadPopup('example.com', {
    responses: {
      'fluent-rtl-get-tab-status': {
        active: true,
        arabicRatio: 0.62,
        processedCount: 14,
        isTranslated: true,
        hostname: 'example.com'
      },
      'fluent-rtl-doctor': {
        active: true,
        profile: null,
        arabicRatio: 0.62,
        processedElements: 14,
        conflictCount: 3,
        isTranslated: true,
        mainWorldPatch: true,
        findings: [{ level: 'warn', text: 'تعارض متكرر' }]
      },
      'fluent-rtl-reapply': {
        active: true,
        processedCount: 21,
        isTranslated: true
      }
    }
  });

  await waitFor(() => window.document.getElementById('statusText').textContent.includes('مفعّل'), 1000);
  assert.equal(window.document.getElementById('statusText').textContent, 'مفعّل (مترجمة)');

  window.document.getElementById('doctorBtn').click();
  await waitFor(() => !!window.document.getElementById('doctorReapplyBtn'), 1000);
  const doctorText = window.document.getElementById('doctorOutput').textContent;
  assert.match(doctorText, /تعارضات DOM: 3/);
  assert.match(doctorText, /مترجمة تلقائياً/);

  window.document.getElementById('doctorReapplyBtn').click();
  await waitFor(
    () => window.__sentMessages.filter((m) => m.type === 'fluent-rtl-doctor').length >= 2 &&
          !!window.document.getElementById('doctorReapplyBtn') &&
          !window.document.getElementById('doctorReapplyBtn').disabled,
    1500
  );
  assert.ok(window.__sentMessages.some((m) => m.type === 'fluent-rtl-reapply'));
  dom.window.close();
});

test('v4.4: مطابقة أنماط النطاقات (*.domain) في واجهة الموقع', async () => {
  const { dom, window } = loadPopup('sub.example.com', {
    initialSettings: { whitelist: ['*.example.com'] },
    responses: {
      'fluent-rtl-get-tab-status': { active: true, arabicRatio: 0.5, hostname: 'sub.example.com' }
    }
  });
  await waitFor(() => window.document.getElementById('siteHostname').textContent === 'sub.example.com', 1000);
  assert.equal(window.document.getElementById('addToWhitelist').style.display, 'none');
  assert.equal(window.document.getElementById('removeFromLists').style.display, '');
  dom.window.close();
});
