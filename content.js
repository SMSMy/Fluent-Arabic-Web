/**
 * content.js — المنطق الرئيسي للإضافة (Content Script)
 *
 * المسؤوليات:
 * 1. استقبال الإعدادات من background.js
 * 2. كشف المحتوى العربي
 * 3. تجميد transitions
 * 4. تطبيق RTL على النصوص
 * 5. معالجة Shadow DOM
 * 6. حقن الخطوط والأنماط
 * 7. تطبيق إصلاحات الموقع
 * 8. إعداد MutationObserver + IntersectionObserver
 * 9. إزالة كل شيء عند التعطيل
 */
(function () {
  'use strict';

  // === المراجع ===
  var detector = window.FluentRTL.detector;
  var bidiFix = window.FluentRTL.bidiFix;
  var transitionGuard = window.FluentRTL.transitionGuard;
  var transformFixer = window.FluentRTL.transformFixer;
  var shadowDOMTraverser = window.FluentRTL.shadowDOMTraverser;
  var siteProfiles = window.FluentRTL.siteProfiles;

  // === الإعدادات الافتراضية المحلية ===
  var DEFAULT_SETTINGS = {
    enabled: true,
    autoDetect: true,
    detectionThreshold: 0.15,
    font: 'thmanyah',
    customFonts: [],
    whitelist: [],
    blacklist: [],
    perSite: {}
  };

  // === الحالة ===
  var isActive = false;
  var isManualOverride = false;
  var settings = Object.assign({}, DEFAULT_SETTINGS);
  var _wasTranslated = false;
  var _conflictCount = 0;
  var _conflictTargets = [];
  var _attrConflictTracker = typeof WeakMap !== 'undefined' ? new WeakMap() : null;

  // === عناصر DOM المُدارة ===
  var injectedElements = []; // عناصر style و link المحقونة
  var mainObserver = null;   // MutationObserver الرئيسي
  var lazyObserver = null;   // IntersectionObserver للمعالجة الكسولة
  var standbyObserver = null; // #50: MutationObserver خامل للاكتشاف التلقائي عند التعريب لاحقاً
  var standbyTimer = null;   // #50: مؤقت فحص الخمول
  var debounceTimer = null;  // Debounce timer
  // #16: تقليل الـ debounce من 300ms إلى 100ms لتحسين تجربة مواقع الـ streaming
  // #29: قيمتان — يُختار ديناميكياً حسب نوع الـ profile (بث حي أم صفحة ثابتة)
  var STREAMING_DEBOUNCE = 100;
  var STATIC_DEBOUNCE = 300;

  // #1: مصفوفة لتجميع mutations أثناء فترة الـ debounce
  var pendingMutations = [];

  // === CSS Class Marker ===
  var ACTIVE_CLASS = 'fluent-rtl-active';

  // مرجع مستمع Shadow DOM للتنظيف
  var _shadowAttachedHandler = null;

  // #46: اكتشاف «Extension context invalidated» — بعد إعادة تحميل الإضافة
  // وتبقى الصفحات مفتوحة، يموت سياق السكربت القديم؛ هنا ينسحب بصمت وينظف أثره
  function isExtensionAlive() {
    try {
      return !!(chrome && chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }

  var _teardownDone = false;

  function teardownStaleScript() {
    if (_teardownDone) return;
    _teardownDone = true;
    try {
      if (mainObserver) { mainObserver.disconnect(); mainObserver = null; }
      if (lazyObserver) { lazyObserver.disconnect(); lazyObserver = null; }
      if (standbyObserver) { standbyObserver.disconnect(); standbyObserver = null; }
      if (standbyTimer) { clearTimeout(standbyTimer); standbyTimer = null; }
      if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
      pendingMutations = [];
      isActive = false;
      document.documentElement.classList.remove(ACTIVE_CLASS);
      injectedElements.forEach(function (el) {
        if (el && el.parentNode) el.parentNode.removeChild(el);
      });
      injectedElements = [];
      if (_shadowAttachedHandler) {
        document.removeEventListener('fluent-shadow-attached', _shadowAttachedHandler);
        _shadowAttachedHandler = null;
      }
      teardownInputManager();
      if (_translationReapplyTimer) {
        clearTimeout(_translationReapplyTimer);
        _translationReapplyTimer = null;
      }
      if (_spaNavHandler) {
        document.removeEventListener('turbo:render', _spaNavHandler);
        document.removeEventListener('turbo:load', _spaNavHandler);
        document.removeEventListener('pjax:end', _spaNavHandler);
        _spaNavHandler = null;
      }
    } catch (e) { /* ignore */ }
  }

  // =========================================================================
  // 1. استقبال الإعدادات من background.js
  // =========================================================================

  function prunePerSite(perSiteObj) {
    if (!perSiteObj || typeof perSiteObj !== 'object' || Array.isArray(perSiteObj)) return {};
    var clean = {};
    var keys = Object.keys(perSiteObj);
    for (var i = 0; i < keys.length; i++) {
      var host = keys[i];
      var cfg = perSiteObj[host];
      if (!cfg || typeof cfg !== 'object') continue;
      var hasSelectors = Array.isArray(cfg.selectors) && cfg.selectors.length > 0;
      var hasEnabled = typeof cfg.enabled === 'boolean';
      if (hasSelectors || hasEnabled) {
        clean[host] = cfg;
      }
    }
    return clean;
  }

  function loadSettings() {
    return new Promise(function (resolve) {
      chrome.storage.sync.get('fluentRTLSettings', function (syncResult) {
        var base = Object.assign({}, DEFAULT_SETTINGS, (syncResult && syncResult.fluentRTLSettings) || {});
        var legacyPerSite = prunePerSite(base.perSite);

        if (chrome.storage.local && typeof chrome.storage.local.get === 'function') {
          chrome.storage.local.get('fluentRTLPerSite', function (localResult) {
            var localPerSite = prunePerSite(localResult && localResult.fluentRTLPerSite);
            if (Object.keys(localPerSite).length > 0) {
              base.perSite = localPerSite;
            } else if (Object.keys(legacyPerSite).length > 0) {
              base.perSite = legacyPerSite;
              // ترحيل لمرة واحدة إلى chrome.storage.local دون كسر sync الحالية
              try {
                chrome.storage.local.set({ fluentRTLPerSite: legacyPerSite }, function () {
                  void chrome.runtime.lastError;
                });
              } catch (e) { /* ignore */ }
            } else {
              base.perSite = {};
            }
            settings = base;
            resolve(settings);
          });
        } else {
          base.perSite = legacyPerSite;
          settings = base;
          resolve(settings);
        }
      });
    });
  }

  function applySettingsFromMessage(newSettings) {
    // #21: تطبيق الإعدادات مباشرة من الرسالة بدل قراءتها من storage
    settings = Object.assign({}, DEFAULT_SETTINGS, newSettings);
    settings.perSite = prunePerSite(settings.perSite);
  }

  function matchesHostnamePattern(hostname, pattern) {
    if (!hostname || !pattern || typeof pattern !== 'string') return false;
    hostname = hostname.toLowerCase();
    pattern = pattern.trim().toLowerCase();

    if (pattern.indexOf('://') !== -1) {
      try {
        pattern = new URL(pattern).hostname.toLowerCase();
      } catch (e) {
        return false;
      }
    }

    if (pattern.indexOf('/') !== -1) return false;
    if (pattern.indexOf('*.') === 0) {
      var base = pattern.substring(2);
      return hostname === base || hostname.endsWith('.' + base);
    }

    return hostname === pattern;
  }

  function isHostnameInList(hostname, list) {
    if (!hostname || !Array.isArray(list)) return false;
    for (var i = 0; i < list.length; i++) {
      if (matchesHostnamePattern(hostname, list[i])) return true;
    }
    return false;
  }

  // =========================================================================
  // 2. حقن CSS
  // =========================================================================

  function injectCSS(filePath, id) {
    if (!isExtensionAlive()) { teardownStaleScript(); return; }
    var existing = document.getElementById(id);
    if (existing) existing.remove();

    var link = document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    try {
      link.href = chrome.runtime.getURL(filePath);
    } catch (e) {
      // #46: السياق مات — انسحاب صامت
      teardownStaleScript();
      return;
    }
    link.setAttribute('data-fluent-rtl', 'true');
    document.head.appendChild(link);
    injectedElements.push(link);
  }

  function injectStyle(css, id) {
    var existing = document.getElementById(id);
    if (existing) {
      if (existing.textContent === css) return;
      existing.remove();
    }

    var style = document.createElement('style');
    style.id = id;
    style.textContent = css;
    style.setAttribute('data-fluent-rtl', 'true');
    document.head.appendChild(style);
    injectedElements.push(style);
  }

  var ICON_NOT_FILTER = ':not(mat-icon):not(.google-symbols):not(.luminous-icon)' +
    ':not(.material-symbols-outlined):not(.material-symbols-rounded):not(.material-symbols-sharp)' +
    ':not(.material-icons):not(.material-icons-outlined):not(.material-icons-round):not(.material-icons-sharp)' +
    ':not(.fa):not(.fas):not(.far):not(.fab)';

  function injectFont(fontName) {
    if (!fontName || fontName === 'default') return;
    // #46: سياق ميت — انسحاب صامت قبل أي نداء chrome
    if (!isExtensionAlive()) { teardownStaleScript(); return; }

    // ترميز المسافات في مسارات الخطوط
    function urlEncodePath(path) {
      return path.replace(/ /g, '%20');
    }

    // خريطة الخطوط المحلية
    var LOCAL_FONTS = {
      // ──────────────────────────────────────────
      // خط ثمانية تايبفيس
      // ──────────────────────────────────────────
      'thmanyah': {
        // يُعالج بشكل خاص — ثلاث عوائل بأدوار مختلفة
        special: 'thmanyah'
      },
      'al-masmak': {
        family: '"FluentAlMasmak"',
        faces: [
          { src: 'fonts/المصمك.woff2', weight: 400, style: 'normal' }
        ]
      },
      'al-naseeb': {
        family: '"FluentAlNaseeb"',
        faces: [
          { src: 'fonts/النسيب.woff2', weight: 400, style: 'normal' }
        ]
      },
      'al-watad': {
        family: '"FluentAlWatad"',
        faces: [
          { src: 'fonts/الوتد.woff2', weight: 400, style: 'normal' }
        ]
      },
      'year-of-poetry': {
        family: '"FluentYearOfPoetry"',
        faces: [
          { src: 'fonts/خط عام الشعر العربي.woff2', weight: 400, style: 'normal' }
        ]
      },
      'year-of-handicrafts': {
        family: '"FluentYearOfHandicrafts"',
        faces: [
          { src: 'fonts/OTF/TheYearofHandicrafts-Regular.woff2', weight: 400, style: 'normal' },
          { src: 'fonts/OTF/TheYearofHandicrafts-Medium.woff2', weight: 500, style: 'normal' },
          { src: 'fonts/OTF/TheYearofHandicrafts-SemiBold.woff2', weight: 600, style: 'normal' },
          { src: 'fonts/OTF/TheYearofHandicrafts-Bold.woff2', weight: 700, style: 'normal' },
          { src: 'fonts/OTF/TheYearofHandicrafts-Black.woff2', weight: 900, style: 'normal' }
        ]
      },
      'al-awwal': {
        family: '"FluentAlAwwal"',
        faces: [
          { src: 'fonts/Al-Awwal for download page/Al-Awwal/Web fonts/WOFF-2-TT/Al-Awwal Web/Al-AwwalWeb-Regular.woff2', weight: 400, style: 'normal', format: 'woff2' },
          { src: 'fonts/Al-Awwal for download page/Al-Awwal/Web fonts/WOFF-2-TT/Al-Awwal Web/Al-AwwalWeb-Bold.woff2', weight: 700, style: 'normal', format: 'woff2' }
        ]
      },
      'saudi': {
        family: '"FluentSaudi"',
        faces: [
          { src: 'fonts/Saudi for download page/Saudi/Web fonts/WOFF-2-TT/Saudi Web/SaudiWeb-Regular.woff2', weight: 400, style: 'normal', format: 'woff2' },
          { src: 'fonts/Saudi for download page/Saudi/Web fonts/WOFF-2-TT/Saudi Web/SaudiWeb-Bold.woff2', weight: 700, style: 'normal', format: 'woff2' }
        ]
      },
      'year-of-camel': {
        family: '"FluentYearOfCamel"',
        faces: [
          { src: 'fonts/The Year of The Camel/TheYearofTheCamel-Thin.woff2', weight: 100, style: 'normal' },
          { src: 'fonts/The Year of The Camel/TheYearofTheCamel-ExtraLight.woff2', weight: 200, style: 'normal' },
          { src: 'fonts/The Year of The Camel/TheYearofTheCamel-Light.woff2', weight: 300, style: 'normal' },
          { src: 'fonts/The Year of The Camel/TheYearofTheCamel-Regular.woff2', weight: 400, style: 'normal' },
          { src: 'fonts/The Year of The Camel/TheYearofTheCamel-Medium.woff2', weight: 500, style: 'normal' },
          { src: 'fonts/The Year of The Camel/TheYearofTheCamel-Bold.woff2', weight: 700, style: 'normal' },
          { src: 'fonts/The Year of The Camel/TheYearofTheCamel-ExtraBold.woff2', weight: 800, style: 'normal' }
        ]
      }
    };

    var fontConfig = LOCAL_FONTS[fontName];
    if (!fontConfig) return;

    // ──────────────────────────────────────────
    // معالجة خاصة لخط ثمانية
    // ──────────────────────────────────────────
    if (fontConfig.special === 'thmanyah') {
      var sansUrl     = function(w) { return chrome.runtime.getURL('fonts/thmanyah typeface/thmanyahsans/woff2/thmanyahsans-' + w + '.woff2'); };
      var textUrl     = function(w) { return chrome.runtime.getURL('fonts/thmanyah typeface/thmanyahseriftext/woff2/thmanyahseriftext-' + w + '.woff2'); };
      var displayUrl  = function(w) { return chrome.runtime.getURL('fonts/thmanyah typeface/thmanyahserifdisplay/woff2/thmanyahserifdisplay-' + w + '.woff2'); };

      var weights = [
        { name: 'Light',   w: 300 },
        { name: 'Regular', w: 400 },
        { name: 'Medium',  w: 500 },
        { name: 'Bold',    w: 700 },
        { name: 'Black',   w: 900 }
      ];

      // بناء @font-face لكل عائلة
      var css = '';
      for (var wi = 0; wi < weights.length; wi++) {
        var wt = weights[wi];
        // Sans
        css += '@font-face{font-family:"thmanyah Sans";src:url("' + sansUrl(wt.name) + '")format("woff2");font-weight:' + wt.w + ';font-style:normal;font-display:swap;unicode-range:U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF;}';
        // Serif Text
        css += '@font-face{font-family:"thmanyah Serif Text";src:url("' + textUrl(wt.name) + '")format("woff2");font-weight:' + wt.w + ';font-style:normal;font-display:swap;unicode-range:U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF;}';
        // Serif Display
        css += '@font-face{font-family:"thmanyah Serif Display";src:url("' + displayUrl(wt.name) + '")format("woff2");font-weight:' + wt.w + ';font-style:normal;font-display:swap;unicode-range:U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF;}';
      }

      // تطبيق الخطوط حسب دور كل عنصر
      // العناوين الرئيسية → Serif Display
      css += 'html.' + ACTIVE_CLASS + ' h1[data-fluent-rtl-dir="rtl"],' +
             'html.' + ACTIVE_CLASS + ' h2[data-fluent-rtl-dir="rtl"],' +
             'html.' + ACTIVE_CLASS + ' h3[data-fluent-rtl-dir="rtl"]{' +
             '  font-family:"thmanyah Serif Display","thmanyah Sans","Segoe UI",Tahoma,sans-serif !important;' +
             '  font-feature-settings:"calt" 1,"liga" 1,"salt" 1,"cswh" 1;' +  /* كشيدة + أحرف مرسلة */
             '}';

      // عناوين ثانوية → Serif Text
      css += 'html.' + ACTIVE_CLASS + ' h4[data-fluent-rtl-dir="rtl"],' +
             'html.' + ACTIVE_CLASS + ' h5[data-fluent-rtl-dir="rtl"],' +
             'html.' + ACTIVE_CLASS + ' h6[data-fluent-rtl-dir="rtl"]{' +
             '  font-family:"thmanyah Serif Text","thmanyah Sans","Segoe UI",Tahoma,sans-serif !important;' +
             '  font-feature-settings:"calt" 1,"liga" 1,"salt" 1;' +
             '}';

      // النصوص العامة (p, li, span, td ...) → Sans (مع حماية أيقونات الخطوط)
      css += 'html.' + ACTIVE_CLASS + ' [data-fluent-rtl-dir="rtl"]:not(h1):not(h2):not(h3):not(h4):not(h5):not(h6)' + ICON_NOT_FILTER + ',' +
             'html.' + ACTIVE_CLASS + ' [data-fluent-rtl-dir="auto"]' + ICON_NOT_FILTER + '{' +
             '  font-family:"thmanyah Sans","Segoe UI",Tahoma,sans-serif !important;' +
             '  font-feature-settings:"calt" 1,"liga" 1;' +
             '}';

      // ضبط ارتفاع الأسطر للفقرات والقوائم لمنع تداخل الحركات
      css += 'html.' + ACTIVE_CLASS + ' p[data-fluent-rtl-dir="rtl"],' +
             'html.' + ACTIVE_CLASS + ' article[data-fluent-rtl-dir="rtl"],' +
             'html.' + ACTIVE_CLASS + ' li[data-fluent-rtl-dir="rtl"]{' +
             '  line-height: 1.65;' +
             '}';

      injectStyle(css, 'fluent-rtl-font-style');
      return;
    }

    // ──────────────────────────────────────────
    // خطوط أخرى — المنطق الأصلي
    // ──────────────────────────────────────────

    // بناء @font-face declarations
    var css = '';
    for (var i = 0; i < fontConfig.faces.length; i++) {
      var face = fontConfig.faces[i];
      var fontUrl = chrome.runtime.getURL(urlEncodePath(face.src));
      var format = face.format || (face.src.endsWith('.woff2') ? 'woff2' : (face.src.endsWith('.ttf') ? 'truetype' : 'opentype'));
      css += '@font-face {';
      css += '  font-family: ' + fontConfig.family + ';';
      css += '  src: url("' + fontUrl + '") format("' + format + '");';
      css += '  font-weight: ' + face.weight + ';';
      css += '  font-style: ' + face.style + ';';
      css += '  font-display: swap;';
      css += '  unicode-range: U+0600-06FF, U+0750-077F, U+08A0-08FF, U+FB50-FDFF, U+FE70-FEFF;';
      css += '}';
    }

    // تطبيق الخط على العناصر المعالجة (مع حماية أيقونات الخطوط)
    css += 'html.' + ACTIVE_CLASS + ' [data-fluent-rtl-dir="rtl"]' + ICON_NOT_FILTER + ',' +
           'html.' + ACTIVE_CLASS + ' [data-fluent-rtl-dir="auto"]' + ICON_NOT_FILTER + ' {' +
           '  font-family: ' + fontConfig.family + ', "Segoe UI", Tahoma, sans-serif !important;' +
           '}';

    // ضبط ارتفاع الأسطر للفقرات والقوائم لمنع تداخل الحركات
    css += 'html.' + ACTIVE_CLASS + ' p[data-fluent-rtl-dir="rtl"],' +
           'html.' + ACTIVE_CLASS + ' article[data-fluent-rtl-dir="rtl"],' +
           'html.' + ACTIVE_CLASS + ' li[data-fluent-rtl-dir="rtl"] {' +
           '  line-height: 1.65;' +
           '}';

    injectStyle(css, 'fluent-rtl-font-style');
  }

  // =========================================================================
  // 2ب. محددات يدوية لكل موقع (perSite selectors) — تُطبَّق كـ CSS خالص
  // =========================================================================

  /**
   * #30: بناء CSS من قائمة selectors محفوظة للموقع الحالي
   * modes: 'auto' (bidi عادي حسب أول حرف) | 'rtl' (فرض RTL) | 'ltr' (استثناء)
   */
  function buildPerSiteCSS(selectorConfigs) {
    if (!Array.isArray(selectorConfigs) || selectorConfigs.length === 0) return '';

    var css = '';
    for (var i = 0; i < selectorConfigs.length; i++) {
      var cfg = selectorConfigs[i];
      if (!cfg || typeof cfg.selector !== 'string') continue;
      var sel = cfg.selector.trim();
      if (!sel) continue;

      var mode = cfg.mode || 'auto';
      if (mode === 'rtl') {
        css += sel + '{direction:rtl !important;unicode-bidi:isolate !important;text-align:start !important;}';
      } else if (mode === 'ltr') {
        css += sel + '{direction:ltr !important;unicode-bidi:isolate !important;text-align:left !important;}';
      } else {
        css += sel + '{unicode-bidi:plaintext !important;text-align:start !important;}';
      }
    }
    return css;
  }

  function applyPerSiteSelectors(hostname) {
    var perSite = settings.perSite && settings.perSite[hostname];
    var selectors = perSite ? perSite.selectors : null;
    var css = buildPerSiteCSS(selectors);
    if (css) {
      injectStyle(css, 'fluent-rtl-persite-style');
    } else {
      removePerSiteSelectors();
    }
  }

  function removePerSiteSelectors() {
    var el = document.getElementById('fluent-rtl-persite-style');
    if (el && el.parentNode) el.parentNode.removeChild(el);
    injectedElements = injectedElements.filter(function (x) { return x !== el; });
  }

  function getActiveSiteProfile(hostname) {
    var profile = siteProfiles.getProfile(hostname);
    if (!profile) return null;
    if (profile.requireSignatureSelector) {
      try {
        if (!document.querySelector(profile.requireSignatureSelector)) return null;
      } catch (e) { return null; }
    }
    return profile;
  }

  // =========================================================================
  // 3. التفعيل
  // =========================================================================

  /**
   * @param {boolean} force - تجاوز فحص shouldActivate (للتبديل اليدوي)
   */
  function activate(force) {
    if (isActive) return;

    try {
      var hostname = window.location.hostname;

      // فحص القائمة السوداء
      if (isHostnameInList(hostname, settings.blacklist)) return;

      // فحص هل يوجد site profile فعلي لهذا الموقع
      var hasProfile = !!getActiveSiteProfile(hostname);

      // كشف المحتوى العربي — نتخطاه إذا يوجد site profile أو كان تبديل يدوي
      if (!force && !hasProfile && settings.autoDetect) {
        var shouldActivateResult = detector.shouldActivate(settings.detectionThreshold);
        if (!shouldActivateResult) {
          // #50: تفعيل مراقب الخمول لانتظار تعريب الصفحة لاحقاً عبر المترجمات
          setupStandbyObserver();
          return;
        }
      }

      // #50: تنظيف مراقب الخمول لأن الإضافة تنشط الآن
      if (standbyObserver) {
        standbyObserver.disconnect();
        standbyObserver = null;
      }
      if (standbyTimer) {
        clearTimeout(standbyTimer);
        standbyTimer = null;
      }

      isActive = true;
      _wasTranslated = !!(detector.isPageTranslated && detector.isPageTranslated());
      _conflictCount = 0;
      _conflictTargets = [];

      // 1. تجميد transitions
      transitionGuard.freeze();

      // 2. إضافة class marker
      document.documentElement.classList.add(ACTIVE_CLASS);

      // 3. حقن CSS
      injectCSS('styles/base.css', 'fluent-rtl-base-css');
      injectCSS('styles/protection.css', 'fluent-rtl-protection-css');
      injectCSS('styles/fixes.css', 'fluent-rtl-fixes-css');

      // 4. حقن الخط
      injectFont(settings.font);

      // 4ب. تطبيق selectors اليدوية للموقع (perSite)
      applyPerSiteSelectors(hostname);

      // 5. تطبيق bidi fix
      bidiFix.apply(document, function () {
        try {
          // 6. فحص transform conflicts
          transformFixer.scanForTransformConflicts(document);

          // 7. تطبيق site profile
          var profile = getActiveSiteProfile(hostname);
          if (profile) {
            siteProfiles.applyProfile(profile);
          }

          // 8. معالجة Shadow DOM
          setupShadowDOM();

          // 8ب. إدارة حقول الإدخال
          setupInputManager();

          // 9. إعادة transitions بعد المدة المحسوبة
          transitionGuard.unfreeze();
        } catch (e) {
          console.warn('[FluentRTL] Post-processing error:', e.message);
          transitionGuard.forceUnfreeze();
        }
      });

      // 10. إعداد MutationObserver
      setupMutationObserver();

      // 11. إعداد IntersectionObserver
      setupLazyProcessing();

      // #40: متابعة دورية — التطبيقات الديناميكية (Angular) قد تحذف علاماتنا
      // أو تعيد بناء الـ DOM بعد التثبيت؛ مراقب الـ mutations يغطيها،
      // وتمريرة توفيق واحدة بعد 2.5 ثانية تضمن الاتجاه النهائي
      setTimeout(function () {
        if (isActive) {
          selfHealInjectedStyles(600);
          bidiFix.apply(document, null);
        }
      }, 2500);

      // إعلام background.js
      try {
        chrome.runtime.sendMessage({
          type: 'fluent-rtl-status',
          active: true,
          url: window.location.href,
          arabicRatio: detector.getPageArabicRatio()
        }, function () {
          if (chrome.runtime.lastError) { /* ignore */ }
        });
      } catch (e) {
        // #46: سياق ميت — تجاهل (التنظيف تم أعلاه)
      }
    } catch (e) {
      console.error('[FluentRTL] Activation error:', e.message);
      transitionGuard.forceUnfreeze();
      document.documentElement.classList.remove(ACTIVE_CLASS);
      isActive = false;
    }
  }

  // =========================================================================
  // 4. التعطيل
  // =========================================================================

  function deactivate(preserveManualOverride) {
    if (!isActive) return;

    isActive = false;
    _wasTranslated = false;
    _conflictCount = 0;
    _conflictTargets = [];
    if (!preserveManualOverride) {
      isManualOverride = false;
    }

    // 1. تجميد transitions
    transitionGuard.freeze();

    // 2. إزالة class marker
    document.documentElement.classList.remove(ACTIVE_CLASS);

    // 3. إزالة bidi fix
    bidiFix.revert(document);

    // 4. إزالة site profile
    siteProfiles.removeProfile();

    // 4ب. إزالة selectors اليدوية للموقع
    removePerSiteSelectors();

    // 5. إزالة Shadow DOM processing
    shadowDOMTraverser.disconnectAll();
    shadowDOMTraverser.revertAll();

    // 6. إزالة مستمع Shadow DOM
    if (_shadowAttachedHandler) {
      document.removeEventListener('fluent-shadow-attached', _shadowAttachedHandler);
      _shadowAttachedHandler = null;
    }

    // 6ب. إزالة مستمع حقول الإدخال
    teardownInputManager();

    // 7. إزالة MutationObserver
    if (mainObserver) {
      mainObserver.disconnect();
      mainObserver = null;
    }

    // 8. إزالة IntersectionObserver
    if (lazyObserver) {
      lazyObserver.disconnect();
      lazyObserver = null;
    }

    // 9. تنظيف مصفوفة الـ mutations المعلقة
    pendingMutations = [];
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    // 10. إزالة العناصر المحقونة
    injectedElements.forEach(function (el) {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
    injectedElements = [];

    // 11. إزالة سمات skip
    document.querySelectorAll('[data-fluent-rtl-skip]').forEach(function (el) {
      el.removeAttribute('data-fluent-rtl-skip');
    });

    // 12. تصفية الكاش
    if (detector.invalidateCache) detector.invalidateCache();
    if (bidiFix.clearExcludedCache) bidiFix.clearExcludedCache();

    // 13. إعادة transitions
    transitionGuard.forceUnfreeze();

    // إعلام background.js
    try {
      chrome.runtime.sendMessage({
        type: 'fluent-rtl-status',
        active: false,
        url: window.location.href
      }, function () {
        if (chrome.runtime.lastError) { /* ignore */ }
      });
    } catch (e) {
      // #46: سياق ميت — تجاهل
    }

    // #50: إعادة مراقب الخمول لانتظار أي تعريب لاحق عبر المترجم
    if (settings.enabled && settings.autoDetect && !isManualOverride) {
      setupStandbyObserver();
    }
  }

  // =========================================================================
  // 5. التبديل
  // =========================================================================

  function toggle() {
    if (isActive) {
      deactivate();
    } else {
      isManualOverride = true;
      activate(true);
    }
  }

  // =========================================================================
  // 6. Shadow DOM
  // =========================================================================

  function setupShadowDOM() {
    // إزالة المستمع السابق لمنع التسرب
    if (_shadowAttachedHandler) {
      document.removeEventListener('fluent-shadow-attached', _shadowAttachedHandler);
    }

    // الاستماع لـ shadowRoots جديدة من Main World
    _shadowAttachedHandler = function (e) {
      if (!isActive) return;
      var shadowRoot = e.detail && e.detail.shadowRoot;
      if (shadowRoot) {
        shadowDOMTraverser.process(shadowRoot);
        shadowDOMTraverser.observe(shadowRoot);
      }
    };
    document.addEventListener('fluent-shadow-attached', _shadowAttachedHandler);

    // طلب shadowRoots الموجودة مسبقاً
    document.dispatchEvent(new CustomEvent('fluent-shadow-request-existing', {}));
  }

  // =========================================================================
  // 6ب. إدارة حقول الإدخال الديناميكية (Input Manager)
  // =========================================================================

  var _inputHandler = null;

  function setupInputManager() {
    if (_inputHandler) return;
    _inputHandler = function (e) {
      if (!isActive) return;
      var target = e.target;
      if (!target || target.nodeType !== Node.ELEMENT_NODE) return;
      bidiFix.handleInput(target);
    };
    document.addEventListener('input', _inputHandler, true);
    document.addEventListener('keyup', _inputHandler, true);
    document.addEventListener('compositionend', _inputHandler, true);
    document.addEventListener('focusin', _inputHandler, true);
  }

  function teardownInputManager() {
    if (!_inputHandler) return;
    document.removeEventListener('input', _inputHandler, true);
    document.removeEventListener('keyup', _inputHandler, true);
    document.removeEventListener('compositionend', _inputHandler, true);
    document.removeEventListener('focusin', _inputHandler, true);
    _inputHandler = null;
  }

  // =========================================================================
  // 6ج. جدولة إعادة تطبيق الترجمة (Translation Reapply)
  // =========================================================================

  var _translationReapplyTimer = null;
  var _lastTranslationReapply = 0;

  function scheduleTranslationReapply(delayMs) {
    if (!isActive) return;
    var delay = delayMs || 250;
    if (_translationReapplyTimer) clearTimeout(_translationReapplyTimer);
    _translationReapplyTimer = setTimeout(function () {
      _translationReapplyTimer = null;
      if (!isActive) return;
      var now = Date.now();
      if (now - _lastTranslationReapply < 150) return;
      _lastTranslationReapply = now;

      detector.invalidateCache();
      bidiFix.clearExcludedCache();

      bidiFix.apply(document, function () {
        selfHealInjectedStyles(0);
        var hostname = window.location.hostname;
        var profile = getActiveSiteProfile(hostname);
        if (profile) {
          if (siteProfiles.ensureProfileStyleAlive) siteProfiles.ensureProfileStyleAlive();
          if (siteProfiles.refreshTargetSelectors) {
            siteProfiles.refreshTargetSelectors(profile);
          } else {
            siteProfiles.applyProfile(profile);
          }
        }
      });
    }, delay);
  }

  // =========================================================================
  // 7. MutationObserver
  // =========================================================================

  function setupMutationObserver() {
    if (mainObserver) mainObserver.disconnect();
    pendingMutations = [];

    // #29: debounce ديناميكي — قصير لمواقع البث الحي، أطول للصفحات الثابتة
    var profile = getActiveSiteProfile(window.location.hostname);
    var debounceDelay = (profile && profile.streaming) ? STREAMING_DEBOUNCE : STATIC_DEBOUNCE;

    mainObserver = new MutationObserver(function (mutations) {
      // #46: سياق ميت (إعادة تحميل الإضافة) — انسحاب صامت فوري
      if (!isExtensionAlive()) {
        teardownStaleScript();
        return;
      }
      if (!isActive) return;

      // #39: فحص سلامة الأنماط المحقونة (Angular ينظف head أحياناً)
      selfHealInjectedStyles(debounceDelay);

      // #1: تجميع كل الدفعات في مصفوفة واحدة
      pendingMutations.push.apply(pendingMutations, mutations);

      // Debounce — يعيد ضبط الـ timer لكنه يحتفظ بكل الـ mutations
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(function () {
        var toProcess = pendingMutations;
        pendingMutations = [];
        debounceTimer = null;
        handleDOMMutations(toProcess);
      }, debounceDelay);
    });

    mainObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      // #38: مراقبة تغييرات dir/style من التطبيق — كثير من تطبيقات Angular
      // تعيد كتابة dir بعد الـ hydration فيَبدو أن التصحيح «يعود» بعد ثانية
      attributes: true,
      attributeFilter: ['dir', 'style']
    });

    // #50: مراقبة سمات الجذر لضبط التراجع عن الترجمة (Show original)
    try {
      mainObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['lang', 'class', 'dir', 'data-google-lang', '_mstmutation']
      });
    } catch (e) { /* ignore */ }
  }

  // #39: إعادة حقن أي أنماط حذفها التطبيق (منظفات head الموجودة في بعض SPAs)
  var _lastSelfHeal = 0;

  function selfHealInjectedStyles(minIntervalMs) {
    // #46: السياق مات — انسحاب صامت بدل استثناءات متكررة مع كل mutation
    if (!isExtensionAlive()) {
      teardownStaleScript();
      return;
    }
    if (typeof document === 'undefined' || !document || !document.getElementById) return;
    var now = Date.now();
    var minInterval = minIntervalMs || 1000;
    if (now - _lastSelfHeal < minInterval) return;
    _lastSelfHeal = now;

    // أنماط الإضافة الأساسية
    if (!document.getElementById('fluent-rtl-base-css')) {
      injectCSS('styles/base.css', 'fluent-rtl-base-css');
      injectCSS('styles/protection.css', 'fluent-rtl-protection-css');
      injectCSS('styles/fixes.css', 'fluent-rtl-fixes-css');
    }
    if (!document.getElementById('fluent-rtl-font-style') && settings.font && settings.font !== 'default') {
      injectFont(settings.font);
    }
    // نمط الـ profile الخاص بالموقع
    if (siteProfiles.ensureProfileStyleAlive) {
      siteProfiles.ensureProfileStyleAlive();
    }
    // نمط محددات perSite
    var perSiteEl = document.getElementById('fluent-rtl-persite-style');
    var hostname = window.location.hostname;
    var perSite = settings.perSite && settings.perSite[hostname];
    if (!perSiteEl && perSite && perSite.selectors && perSite.selectors.length > 0) {
      applyPerSiteSelectors(hostname);
    }
  }

  var PROSE_BLOCK_SELECTOR = 'p, li, blockquote, h1, h2, h3, h4, h5, h6, td, th, [role="paragraph"], [role="listitem"]';
  var CONFLICT_WINDOW_MS = 2500;
  var CONFLICT_MAX_RETRIES = 3;

  function recordConflictAndCheckBreaker(el) {
    if (!el || !_attrConflictTracker) return false;
    var now = Date.now();
    var history = _attrConflictTracker.get(el) || [];
    var recent = [];
    for (var i = 0; i < history.length; i++) {
      if (now - history[i] <= CONFLICT_WINDOW_MS) {
        recent.push(history[i]);
      }
    }
    recent.push(now);
    _attrConflictTracker.set(el, recent);

    if (recent.length >= CONFLICT_MAX_RETRIES) {
      el.setAttribute('data-fluent-rtl-conflict', 'true');
      el.removeAttribute(bidiFix.MARKER_ATTR);
      el.style.setProperty('unicode-bidi', 'plaintext', '');
      el.style.setProperty('text-align', 'start', '');
      _conflictCount++;
      if (_conflictTargets.length < 10) {
        var tagDesc = el.tagName ? el.tagName.toLowerCase() : 'el';
        var idPart = el.id ? '#' + el.id : '';
        var label = tagDesc + idPart;
        if (_conflictTargets.indexOf(label) === -1) _conflictTargets.push(label);
      }
      return true;
    }
    return false;
  }

  function refreshParentBlock(el) {
    if (!el || !el.closest) return;
    var block = el.closest(PROSE_BLOCK_SELECTOR);
    if (block && block !== el) {
      bidiFix.processElement(block, true);
      if (block.tagName === 'LI') {
        var listEl = block.closest('ul, ol');
        if (listEl) bidiFix.processList(listEl);
      } else if (block.tagName === 'TD' || block.tagName === 'TH') {
        var tableEl = block.closest('table');
        if (tableEl && bidiFix.processTable) bidiFix.processTable(tableEl);
      }
    }
  }

  function handleDOMMutations(mutations) {
    for (var m = 0; m < mutations.length; m++) {
      var mutation = mutations[m];

      // #38: التطبيق غيّر dir/style على عنصر نملكه — نعيد فرض قيمتنا مع كاسر الدائرة
      if (mutation.type === 'attributes') {
        var attrTarget = mutation.target;

        // #50: مراقبة تغييرات الجذر والجسم لكشف الترجمة والتراجع الصريح عنها فقط
        if (attrTarget === document.documentElement || attrTarget === document.body) {
          var rootAttrName = mutation.attributeName;
          if (rootAttrName === 'class' || rootAttrName === 'lang' || rootAttrName === 'dir' ||
              rootAttrName === 'data-google-lang' || rootAttrName === '_mstmutation') {
            if (isActive) {
              detector.invalidateCache();
              var isTrans = detector.isPageTranslated();
              var wasTranslated = _wasTranslated;
              _wasTranslated = isTrans;
              var hasSiteProf = !!getActiveSiteProfile(window.location.hostname);

              if (isTrans) {
                scheduleTranslationReapply(200);
              } else if (wasTranslated && !isManualOverride) {
                // التراجع الفعلي عن الترجمة (Show Original) — فقط عند الانتقال الصريح من مترجمة إلى غير مترجمة
                if (!hasSiteProf && !detector.shouldActivate(settings.detectionThreshold)) {
                  deactivate(false);
                  return;
                } else if (hasSiteProf && !detector.shouldActivate(settings.detectionThreshold)) {
                  bidiFix.revert(document);
                }
              }
            } else if (settings.enabled && settings.autoDetect) {
              detector.invalidateCache();
              if (detector.isPageTranslated() || detector.shouldActivate(settings.detectionThreshold)) {
                activate(false);
              }
            }
          }
          continue;
        }

        if (attrTarget && attrTarget.nodeType === Node.ELEMENT_NODE &&
            attrTarget.hasAttribute(bidiFix.MARKER_ATTR) &&
            !attrTarget.hasAttribute('data-fluent-rtl-conflict')) {
          var markerDir = attrTarget.getAttribute(bidiFix.MARKER_ATTR);
          var currentDir = attrTarget.getAttribute('dir');
          var currentBidi = attrTarget.style.getPropertyValue('unicode-bidi');
          var dirMismatch = (markerDir === 'rtl' && currentDir !== 'rtl') ||
                            (markerDir === 'auto' && currentDir !== 'auto');
          var bidiMismatch = (markerDir === 'rtl' && currentBidi !== 'isolate');

          if (dirMismatch || bidiMismatch) {
            if (!recordConflictAndCheckBreaker(attrTarget)) {
              if (markerDir === 'rtl' && currentDir !== 'rtl') {
                attrTarget.setAttribute('dir', 'rtl');
              } else if (markerDir === 'auto' && currentDir !== 'auto') {
                attrTarget.setAttribute('dir', 'auto');
              }
              if (markerDir === 'rtl' && currentBidi !== 'isolate') {
                attrTarget.style.setProperty('unicode-bidi', 'isolate', '');
              }
            }
          }
        }
        continue;
      }

      // معالجة العناصر والعقد النصية المضافة
      for (var n = 0; n < mutation.addedNodes.length; n++) {
        var node = mutation.addedNodes[n];

        if (node.nodeType === Node.TEXT_NODE) {
          var textParent = node.parentElement;
          if (textParent && !textParent.hasAttribute('data-fluent-rtl-conflict')) {
            bidiFix.processElement(textParent);
            refreshParentBlock(textParent);
          }
          continue;
        }

        if (node.nodeType === Node.ELEMENT_NODE) {
          // كشف مؤشرات ترجمة Google / Edge في العقد المضافة
          var isTranslationNode = (node.tagName === 'FONT') ||
            (node.hasAttribute && (node.hasAttribute('_msthash') || node.hasAttribute('_msttexthash'))) ||
            (node.classList && (node.classList.contains('translated-rtl') || node.classList.contains('goog-text-highlight')));

          if (isTranslationNode && detector.isPageTranslated()) {
            _wasTranslated = true;
            scheduleTranslationReapply(200);
          }

          var existingMarker = node.getAttribute(bidiFix.MARKER_ATTR);
          if (!existingMarker || existingMarker === 'auto') {
            bidiFix.processElement(node);
            bidiFix.handleInput(node);
          }

          // إعادة تقييم حاوية الكتلة عند إضافة عنصر سطري (FONT, SPAN, CODE, STRONG...)
          var tagUpper = node.tagName ? node.tagName.toUpperCase() : '';
          if (tagUpper === 'FONT' || tagUpper === 'SPAN' || tagUpper === 'CODE' ||
              tagUpper === 'STRONG' || tagUpper === 'B' || tagUpper === 'EM' || tagUpper === 'A' ||
              (node.classList && node.classList.contains('goog-text-highlight'))) {
            refreshParentBlock(node);
          }

          // معالجة الأبناء النصية (تشمل الترقية من auto وإعادة التقييم)
          try {
            var children = node.querySelectorAll(bidiFix.TEXT_SELECTORS);
            for (var c = 0; c < children.length; c++) {
              var child = children[c];
              var childMarker = child.getAttribute(bidiFix.MARKER_ATTR);
              if (!childMarker || childMarker === 'auto') {
                bidiFix.processElement(child);
              }
            }
          } catch (e) { /* ignore */ }

          // معالجة القوائم والجداول داخل العقدة المضافة
          try {
            if (node.matches && node.matches('ul, ol')) bidiFix.processList(node);
            var addedLists = node.querySelectorAll('ul, ol');
            for (var al = 0; al < addedLists.length; al++) {
              bidiFix.processList(addedLists[al]);
            }
            if (bidiFix.processTable) {
              if (node.matches && node.matches('table')) bidiFix.processTable(node);
              var addedTables = node.querySelectorAll('table');
              for (var at = 0; at < addedTables.length; at++) {
                bidiFix.processTable(addedTables[at]);
              }
            }
          } catch (e) { /* ignore */ }

          // معالجة حقول الإدخال داخل العقدة المضافة
          try {
            var inputs = node.querySelectorAll('textarea, input, [contenteditable="true"], [contenteditable=""]');
            for (var inp = 0; inp < inputs.length; inp++) {
              bidiFix.handleInput(inputs[inp]);
            }
          } catch (e) { /* ignore */ }

          // Shadow root جديدة
          if (node.shadowRoot) {
            shadowDOMTraverser.process(node.shadowRoot);
            shadowDOMTraverser.observe(node.shadowRoot);
          }
        }
      }

      // تغييرات النص — إعادة التقييم لمواقع البث الحي، الترقية، أو الرجوع للإنجليزية
      if (mutation.type === 'characterData' && mutation.target.parentElement) {
        var parentEl = mutation.target.parentElement;
        var prof = getActiveSiteProfile(window.location.hostname);
        if (prof && prof.streaming) {
          bidiFix.processElement(parentEl);
          refreshParentBlock(parentEl);
        } else {
          bidiFix.processElement(parentEl);
          refreshParentBlock(parentEl);
        }
      }
    }
  }

  // =========================================================================
  // 7ب. مراقب الخمول للاكتشاف التلقائي عند التعريب (Standby Observer)
  // =========================================================================

  function setupStandbyObserver() {
    if (standbyObserver) {
      standbyObserver.disconnect();
      standbyObserver = null;
    }
    if (isActive) return;
    if (!settings.enabled || !settings.autoDetect) return;

    var hostname = window.location.hostname;
    if (isHostnameInList(hostname, settings.blacklist)) return;

    standbyObserver = new MutationObserver(function (mutations) {
      if (!isExtensionAlive()) { teardownStaleScript(); return; }
      if (isActive) {
        if (standbyObserver) { standbyObserver.disconnect(); standbyObserver = null; }
        return;
      }

      var hasTrigger = false;
      for (var i = 0; i < mutations.length; i++) {
        var m = mutations[i];
        if (m.type === 'attributes') {
          var name = m.attributeName;
          if (name === 'lang' || name === 'class' || name === 'dir' || name === 'data-google-lang' || name === '_mstmutation') {
            hasTrigger = true;
            break;
          }
        } else if (m.type === 'childList') {
          for (var a = 0; a < m.addedNodes.length; a++) {
            var node = m.addedNodes[a];
            if (node.nodeType === Node.ELEMENT_NODE) {
              if (node.tagName === 'FONT' || (node.classList && (node.classList.contains('translated-rtl') || node.classList.contains('goog-te-banner-frame')))) {
                hasTrigger = true;
                break;
              }
              if (detector.hasArabicContent(node.textContent || '')) {
                hasTrigger = true;
                break;
              }
            } else if (node.nodeType === Node.TEXT_NODE && detector.hasArabicContent(node.textContent || '')) {
              hasTrigger = true;
              break;
            }
          }
          if (hasTrigger) break;
        }
      }

      if (hasTrigger) {
        if (standbyTimer) clearTimeout(standbyTimer);
        standbyTimer = setTimeout(function () {
          standbyTimer = null;
          if (isActive) return;
          detector.invalidateCache();
          var isTrans = detector.isPageTranslated && detector.isPageTranslated();
          var shouldAct = detector.shouldActivate(settings.detectionThreshold);
          if (isTrans || shouldAct) {
            if (standbyObserver) {
              standbyObserver.disconnect();
              standbyObserver = null;
            }
            activate(false);
          }
        }, 200);
      }
    });

    try {
      standbyObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['lang', 'class', 'dir', 'data-google-lang', '_mstmutation'],
        childList: true,
        subtree: true
      });
    } catch (e) { /* ignore */ }
  }

  // =========================================================================
  // 8. IntersectionObserver (Lazy Processing)
  // =========================================================================

  function setupLazyProcessing() {
    if (!('IntersectionObserver' in window)) return;

    if (lazyObserver) lazyObserver.disconnect();

    lazyObserver = new IntersectionObserver(function (entries) {
      if (!isActive) return;

      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (entry.isIntersecting) {
          var el = entry.target;
          bidiFix.processElement(el);
          lazyObserver.unobserve(el);
        }
      }
    }, {
      rootMargin: '200px',
      threshold: 0.1
    });

    // مراقبة العناصر غير المرئية التي لم تُعالج
    try {
      var unprocessed = document.querySelectorAll(bidiFix.TEXT_SELECTORS);
      for (var i = 0; i < unprocessed.length; i++) {
        var el = unprocessed[i];
        if (!el.hasAttribute(bidiFix.MARKER_ATTR)) {
          lazyObserver.observe(el);
        }
      }
    } catch (e) { /* ignore */ }
  }

  // =========================================================================
  // 8ب. Element Picker — التقاط عنصر وحفظ selector للموقع الحالي
  // =========================================================================

  var pickerActive = false;
  var _pickerHighlightEl = null;
  var _pickerOverHandler = null;
  var _pickerClickHandler = null;
  var _pickerEscHandler = null;

  function startElementPicker() {
    if (pickerActive) return;
    pickerActive = true;

    _pickerHighlightEl = document.createElement('div');
    _pickerHighlightEl.style.cssText =
      'position:fixed;z-index:2147483647;pointer-events:none;' +
      'border:2px solid #4CAF50;background:rgba(76,175,80,0.15);border-radius:4px;' +
      'transition:all 0.08s ease;display:none;';
    document.documentElement.appendChild(_pickerHighlightEl);

    _pickerOverHandler = function (e) {
      if (!pickerActive) return;
      var target = e.target;
      if (!target || target === _pickerHighlightEl || !target.getBoundingClientRect) return;
      try {
        var r = target.getBoundingClientRect();
        _pickerHighlightEl.style.display = 'block';
        _pickerHighlightEl.style.left = r.left + 'px';
        _pickerHighlightEl.style.top = r.top + 'px';
        _pickerHighlightEl.style.width = r.width + 'px';
        _pickerHighlightEl.style.height = r.height + 'px';
      } catch (err) { /* ignore */ }
    };

    _pickerClickHandler = function (e) {
      if (!pickerActive) return;
      e.preventDefault();
      e.stopPropagation();
      var target = e.target;
      if (!target || target === _pickerHighlightEl) return;
      var selector = buildStableSelector(target);
      stopElementPicker();
      savePickedSelector(selector);
    };

    _pickerEscHandler = function (e) {
      if (e.key === 'Escape') stopElementPicker();
    };

    document.addEventListener('mouseover', _pickerOverHandler, true);
    document.addEventListener('click', _pickerClickHandler, true);
    document.addEventListener('keydown', _pickerEscHandler, true);
    document.body.style.cursor = 'crosshair';
  }

  function stopElementPicker() {
    if (!pickerActive) return;
    pickerActive = false;
    document.removeEventListener('mouseover', _pickerOverHandler, true);
    document.removeEventListener('click', _pickerClickHandler, true);
    document.removeEventListener('keydown', _pickerEscHandler, true);
    if (_pickerHighlightEl && _pickerHighlightEl.parentNode) {
      _pickerHighlightEl.parentNode.removeChild(_pickerHighlightEl);
    }
    _pickerHighlightEl = null;
    if (document.body) document.body.style.cursor = '';
  }

  /**
   * #31: بناء selector مستقر — data-testid ثم id ثم aria-label ثم
   * **كلاسات مستقرة فريدة** ثم مرساة قريبة ثم مسار وسوم
   * (التفضيل للكلاس الفريد القصير على المسار الطويل — أكثر مقاوَمة لإعادة الرسم)
   */
  function escapeCssIdentifier(value) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(String(value));
    }
    return String(value).replace(/([^\w-])/g, '\\$1');
  }

  function escapeCssString(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  function isObfuscatedOrTailwindClass(cls) {
    if (!cls || cls.length <= 3 || cls.length >= 30) return true;
    // تجنب كلاسات Tailwind المعقدة والحاويات القوسية والهاشات المشوّهة
    if (/[\[\]:\/!@]/.test(cls)) return true;
    if (/\d{3,}/.test(cls)) return true;
    if (/^[a-zA-Z0-9]{4,8}_[a-zA-Z]/.test(cls)) return true;
    if (/^_?[a-f0-9]{6,}$/i.test(cls)) return true;
    if (/^(css|sc|emotion|jss|styled|grok|ng)-/i.test(cls)) return true;
    return false;
  }

  function getStableClasses(el) {
    var stableClasses = [];
    try {
      var classes = Array.prototype.slice.call(el.classList || []);
      for (var i = 0; i < classes.length && stableClasses.length < 2; i++) {
        var cls = classes[i];
        if (!isObfuscatedOrTailwindClass(cls)) {
          stableClasses.push(cls);
        }
      }
    } catch (e) { /* ignore */ }
    return stableClasses;
  }

  function isUniqueValidSelector(candidate) {
    if (!candidate) return false;
    try {
      return window.document.querySelectorAll(candidate).length === 1;
    } catch (e) {
      return false;
    }
  }

  function tagPath(el, stopParent) {
    var parts = [];
    var current = el;
    var depth = 0;
    while (current && current !== stopParent && current.nodeType === Node.ELEMENT_NODE && depth < 5) {
      var tag = current.tagName.toLowerCase();
      var parent = current.parentElement;
      if (parent) {
        var siblings = Array.prototype.slice.call(parent.children);
        var sameTagCount = 0;
        for (var i = 0; i < siblings.length; i++) {
          if (siblings[i].tagName === current.tagName) sameTagCount++;
        }
        if (sameTagCount > 1) {
          var index = Array.prototype.indexOf.call(siblings, current) + 1;
          parts.unshift(tag + ':nth-of-type(' + index + ')');
        } else {
          parts.unshift(tag);
        }
      } else {
        parts.unshift(tag);
      }
      current = parent;
      depth++;
    }
    return parts.join(' > ');
  }

  function buildStableSelector(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return 'body';

    var testId = el.getAttribute('data-testid');
    if (testId) {
      var testSel = el.tagName.toLowerCase() + '[data-testid="' + escapeCssString(testId) + '"]';
      if (isUniqueValidSelector(testSel)) return testSel;
    }

    if (el.id) {
      var idSel = '#' + escapeCssIdentifier(el.id);
      if (isUniqueValidSelector(idSel)) return idSel;
    }

    var aria = el.getAttribute('aria-label');
    if (aria && aria.trim().length > 0 && aria.length <= 80) {
      var ariaSel = el.tagName.toLowerCase() + '[aria-label="' + escapeCssString(aria.trim()) + '"]';
      if (isUniqueValidSelector(ariaSel)) return ariaSel;
    }

    var tag = el.tagName.toLowerCase();
    var stableClasses = getStableClasses(el);
    if (stableClasses.length > 0) {
      var candidate = tag + '.' + stableClasses.map(escapeCssIdentifier).join('.');
      if (isUniqueValidSelector(candidate)) {
        return candidate;
      }
    }

    var current = el.parentElement;
    var depth = 0;
    while (current && depth < 4) {
      if (current.id) {
        return '#' + escapeCssIdentifier(current.id) + ' > ' + tagPath(el, current);
      }
      var parentTestId = current.getAttribute('data-testid');
      if (parentTestId) {
        return current.tagName.toLowerCase() + '[data-testid="' + escapeCssString(parentTestId) + '"] > ' + tagPath(el, current);
      }
      current = current.parentElement;
      depth++;
    }

    if (stableClasses.length > 0) {
      return tag + '.' + stableClasses.map(escapeCssIdentifier).join('.');
    }

    return tagPath(el, null);
  }

  function savePickedSelector(selector) {
    if (!isExtensionAlive()) { teardownStaleScript(); return; }
    var hostname = window.location.hostname;
    loadSettings().then(function () {
      var perSite = prunePerSite(settings.perSite);
      var site = perSite[hostname] = perSite[hostname] || {};
      site.selectors = site.selectors || [];

      var exists = site.selectors.some(function (s) { return s && s.selector === selector; });
      if (!exists) {
        site.selectors.push({ selector: selector, mode: 'auto', addedAt: Date.now() });
      }
      settings.perSite = perSite;

      var targetStorage = (chrome.storage.local && typeof chrome.storage.local.set === 'function')
        ? chrome.storage.local
        : chrome.storage.sync;
      var payload = (targetStorage === chrome.storage.local)
        ? { fluentRTLPerSite: perSite }
        : { fluentRTLSettings: Object.assign({}, settings, { perSite: perSite }) };

      targetStorage.set(payload, function () {
        if (chrome.runtime && chrome.runtime.lastError) {
          showPickerToast('⚠️ تعذر حفظ المحدد: ' + chrome.runtime.lastError.message);
          return;
        }
        if (isActive) {
          applyPerSiteSelectors(hostname);
        }
        showPickerToast('✓ حُفظ المحدد: ' + selector);
      });
    });
  }

  function showPickerToast(text) {
    var toast = document.createElement('div');
    toast.textContent = text;
    var side = (document.documentElement.dir === 'rtl') ? 'right:24px' : 'left:24px';
    toast.style.cssText =
      'position:fixed;bottom:24px;' + side + ';z-index:2147483647;' +
      'background:#0F6E56;color:#fff;padding:10px 16px;border-radius:10px;' +
      'font-family:sans-serif;font-size:13px;box-shadow:0 4px 16px rgba(0,0,0,0.3);';
    document.documentElement.appendChild(toast);
    setTimeout(function () {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 3000);
  }

  // =========================================================================
  // 8ج. طبيب الموقع — تشخيص سبب فشل/نجاح الإضافة في هذه الصفحة
  // =========================================================================

  function runDoctor() {
    return new Promise(function (resolve) {
      var hostname = window.location.hostname;
      var profile = getActiveSiteProfile(hostname);
      var processedCount = 0;
      try {
        processedCount = document.querySelectorAll('[' + bidiFix.MARKER_ATTR + ']').length;
      } catch (e) { /* ignore */ }

      var report = {
        url: window.location.href,
        hostname: hostname,
        active: isActive,
        enabled: settings.enabled,
        autoDetect: settings.autoDetect,
        arabicRatio: detector.getPageArabicRatio(),
        threshold: settings.detectionThreshold || 0.15,
        nativeRTL: detector.isLikelyArabicNativeSite(),
        isTranslated: !!(detector.isPageTranslated && detector.isPageTranslated()),
        profile: profile ? profile.id : null,
        blacklisted: isHostnameInList(hostname, settings.blacklist),
        whitelisted: isHostnameInList(hostname, settings.whitelist),
        hasPerSite: !!(settings.perSite && settings.perSite[hostname]),
        perSiteSelectorCount: (settings.perSite && settings.perSite[hostname] && settings.perSite[hostname].selectors) ? settings.perSite[hostname].selectors.length : 0,
        processedElements: processedCount,
        conflictCount: _conflictCount,
        conflictTargets: _conflictTargets.slice(),
        mainWorldPatch: null,
        findings: []
      };

      // #32: فحص نبض الـ MAIN world patch (shadow-patch.js) عبر حدث DOM يعبر العوالم
      var gotHeartbeat = false;
      function onHeartbeat() { gotHeartbeat = true; }
      document.addEventListener('fluent-shadow-patch-alive', onHeartbeat);
      document.dispatchEvent(new CustomEvent('fluent-shadow-request-alive'));

      setTimeout(function () {
        document.removeEventListener('fluent-shadow-patch-alive', onHeartbeat);
        report.mainWorldPatch = gotHeartbeat;
        buildFindings(report);
        resolve(report);
      }, 350);
    });
  }

  function buildFindings(report) {
    var f = report.findings;
    if (!report.enabled) {
      f.push({ level: 'info', text: 'الإضافة معطّلة كلياً من الإعدادات.' });
    }
    if (report.blacklisted) {
      f.push({ level: 'info', text: 'الموقع في القائمة السوداء — لن تُفعَّل الإضافة هنا.' });
    }
    if (report.isTranslated) {
      f.push({ level: 'ok', text: 'صفحة مترجمة مكتشفة — المراقب يحدّث الاتجاه مع تغيّر الترجمة.' });
    }
    if (report.nativeRTL) {
      f.push({ level: 'info', text: 'الموقع أصلي RTL — لا حاجة للتدخل.' });
    }
    if (report.active) {
      if (report.profile) {
        f.push({ level: 'ok', text: 'يوجد profile جاهز لهذا الموقع: ' + report.profile + '.' });
      }
      if (report.hasPerSite) {
        f.push({ level: 'ok', text: 'توجد محددات يدوية لهذا الموقع: ' + report.perSiteSelectorCount + '.' });
      }
      if (report.conflictCount > 0) {
        f.push({
          level: 'warn',
          text: 'رُصد ' + report.conflictCount + ' تعارض إعادة رسم من التطبيق (' +
            (report.conflictTargets.join(', ') || 'DOM') +
            ') وتم تهدئتها بكاسر الدائرة — يمكنك استخدام «التقاط عنصر» لتثبيت قاعدة CSS إن لزم.'
        });
      }
      if (report.processedElements === 0) {
        f.push({ level: 'warn', text: 'لم يُعالج أي عنصر — النصوص قد تكون داخل flex containers أو عناصر مستثناة (code/pre).' });
      } else {
        f.push({ level: 'ok', text: 'عناصر عولجت: ' + report.processedElements + '.' });
      }
      if (!report.mainWorldPatch) {
        f.push({ level: 'warn', text: 'لم يصل الـ patch إلى MAIN world (ربما CSP) — Shadow DOM لن يُعالج.' });
      }
    } else {
      if (!report.profile && !report.whitelisted && report.arabicRatio < report.threshold) {
        f.push({
          level: 'warn',
          text: 'نسبة العربية (' + Math.round(report.arabicRatio * 100) + '%) أقل من العتبة (' + Math.round(report.threshold * 100) + '%). ارفع الحساسية، أو أضف الموقع للقائمة البيضاء، أو استخدم «التقاط عنصر».'
        });
      } else {
        f.push({ level: 'info', text: 'الإضافة غير مفعّلة في هذا التبويب.' });
      }
    }
    if (f.length === 0) {
      f.push({ level: 'ok', text: 'كل شيء يبدو طبيعياً.' });
    }
  }

  // =========================================================================
  // 9. الرسائل من background.js / popup
  // =========================================================================

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || !message.type) return false;

    // #46: السياق مات — لا نستطيع الرد بأمان
    if (!isExtensionAlive()) {
      teardownStaleScript();
      try { sendResponse({}); } catch (e) { /* ignore */ }
      return false;
    }

    switch (message.type) {
      case 'fluent-rtl-toggle':
        toggle();
        sendResponse({ active: isActive });
        return false; // sync response

      case 'fluent-rtl-activate':
        isManualOverride = true;
        activate(true);
        sendResponse({ active: isActive });
        return false;

      case 'fluent-rtl-deactivate':
        deactivate();
        sendResponse({ active: isActive });
        return false;

      case 'fluent-rtl-get-status':
        var processedCount = 0;
        try {
          processedCount = document.querySelectorAll('[' + bidiFix.MARKER_ATTR + ']').length;
        } catch (e) { /* ignore */ }
        sendResponse({
          active: isActive,
          arabicRatio: detector.getPageArabicRatio(),
          processedCount: processedCount,
          isTranslated: detector.isPageTranslated(),
          conflictCount: _conflictCount,
          url: window.location.href,
          hostname: window.location.hostname
        });
        return false;

      case 'fluent-rtl-reapply':
        detector.invalidateCache();
        bidiFix.clearExcludedCache();
        if (!isActive) {
          isManualOverride = true;
          activate(true);
        } else {
          selfHealInjectedStyles(0);
          bidiFix.apply(document, function () {
            var prof = getActiveSiteProfile(window.location.hostname);
            if (prof && siteProfiles.refreshTargetSelectors) {
              siteProfiles.refreshTargetSelectors(prof);
            }
          });
        }
        var updatedCount = 0;
        try {
          updatedCount = document.querySelectorAll('[' + bidiFix.MARKER_ATTR + ']').length;
        } catch (e) { /* ignore */ }
        sendResponse({ active: isActive, processedCount: updatedCount, isTranslated: detector.isPageTranslated() });
        return false;

      case 'fluent-rtl-settings-updated':
        var wasManualOverride = isManualOverride;

        // #21: استخدم الإعدادات الواردة في الرسالة مباشرة بدل قراءتها من storage
        if (message.settings) {
          applySettingsFromMessage(message.settings);
        } else {
          // fallback إلى القراءة من storage إذا لم تُرسل الإعدادات
          loadSettings().then(function () {
            if (isActive) {
              deactivate(true);
              if (settings.enabled) activate(wasManualOverride);
            } else if (settings.enabled) {
              activate(wasManualOverride);
            }
          });
          sendResponse({ received: true });
          return true; // async
        }
        if (isActive) {
          deactivate(true);
          if (settings.enabled) activate(wasManualOverride);
        } else if (settings.enabled) {
          activate(wasManualOverride);
        }
        sendResponse({ received: true });
        return false;

      case 'fluent-rtl-update-font':
        if (isActive) {
          injectFont(message.font);
          settings.font = message.font;
        }
        sendResponse({ applied: true });
        return false;

      case 'fluent-rtl-start-picker':
        startElementPicker();
        sendResponse({ started: true });
        return false;

      case 'fluent-rtl-stop-picker':
        stopElementPicker();
        sendResponse({ stopped: true });
        return false;

      case 'fluent-rtl-doctor':
        runDoctor().then(function (report) {
          sendResponse(report);
        });
        return true; // async

      default:
        // #3: لرسائل غير معروفة — لا نعيد true (لن نستدعي sendResponse لاحقاً)
        return false;
    }
  });

  // =========================================================================
  // 10. التهيئة
  // =========================================================================

  var _spaNavHandler = null;

  function setupSPANavigation() {
    if (_spaNavHandler) return;
    _spaNavHandler = function () {
      if (!isExtensionAlive()) { teardownStaleScript(); return; }
      if (isActive) {
        selfHealInjectedStyles(0);
        detector.invalidateCache();
        bidiFix.clearExcludedCache();
        bidiFix.apply(document, function () {
          var prof = getActiveSiteProfile(window.location.hostname);
          if (prof) {
            if (siteProfiles.ensureProfileStyleAlive) siteProfiles.ensureProfileStyleAlive();
            if (siteProfiles.refreshTargetSelectors) siteProfiles.refreshTargetSelectors(prof);
          }
        });
      } else if (settings.enabled && settings.autoDetect) {
        detector.invalidateCache();
        if (detector.isPageTranslated() || detector.shouldActivate(settings.detectionThreshold)) {
          activate(false);
        }
      }
    };

    document.addEventListener('turbo:render', _spaNavHandler);
    document.addEventListener('turbo:load', _spaNavHandler);
    document.addEventListener('pjax:end', _spaNavHandler);
  }

  async function init() {
    try {
      await loadSettings();

      var hostname = window.location.hostname;

      // تهيئة مراقبة تنقلات SPA (مثل GitHub Turbo / pjax)
      setupSPANavigation();

      // فحص القائمة السوداء — دائماً أولاً
      if (isHostnameInList(hostname, settings.blacklist)) {
        return;
      }

      // فحص القائمة البيضاء — تفعيل مباشر
      if (isHostnameInList(hostname, settings.whitelist)) {
        activate(true);
        return;
      }

      // فحص perSite إعدادات يدوية
      if (settings.perSite && settings.perSite[hostname]) {
        var perSiteConfig = settings.perSite[hostname];
        if (perSiteConfig.enabled === false) return;
        if (perSiteConfig.enabled === true) {
          activate(true);
          return;
        }
      }

      // فحص هل يوجد site profile فعلي — يُفعّل بغض النظر عن autoDetect
      var hasProfile = !!getActiveSiteProfile(hostname);

      // تفعيل: إذا الإضافة مفعّلة AND (يوجد profile OR كشف تلقائي)
      if (settings.enabled && (hasProfile || settings.autoDetect)) {
        activate(false);
      }

      // #50: إذا لم تتفعل الإضافة وكان الكشف التلقائي مفعلاً، تشغيل مراقب الخمول
      if (!isActive && settings.enabled && settings.autoDetect) {
        setupStandbyObserver();
      }
    } catch (e) {
      console.warn('[FluentRTL] Init error:', e.message);
    }
  }

  // بدء التهيئة
  init();

  // تصدير حالة للـ debug
  window.FluentRTL.isActive = function () { return isActive; };
  window.FluentRTL.toggle = toggle;
  window.FluentRTL.activate = function () { activate(true); };
  window.FluentRTL.deactivate = deactivate;
})();
