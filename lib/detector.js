/**
 * lib/detector.js — كشف المحتوى العربي
 *
 * يوفر:
 * - detectDirection(text): كشف اتجاه النص بناءً على نسبة الحروف العربية
 * - hasArabicContent(text): فحص سريع هل النص يحتوي عربي
 * - getPageArabicRatio(): نسبة العربية في الصفحة كاملة
 * - shouldActivate(): هل نفعل RTL على هذه الصفحة؟
 */
(function () {
  'use strict';

  window.FluentRTL = window.FluentRTL || {};

  // نطاق الحروف العربية في Unicode — بدون g flag لمنع مشاكل lastIndex
  var ARABIC_RANGE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

  // نسخة مع g flag للاستخدام مع match() فقط
  var ARABIC_RANGE_GLOBAL = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;

  // كاش للنتائج لتجنب إعادة الحساب
  var _cachedPageRatio = null;
  var _cachedPageRatioDirty = true;

  /**
   * كشف اتجاه النص بناءً على نسبة الحروف العربية
   * @param {string} text - النص المراد فحصه
   * @returns {'rtl'|'auto'|null} - rtl (>30% عربي), auto (0-30%), null (لا حروف عربية)
   */
  function detectDirection(text) {
    if (!text || typeof text !== 'string') return null;

    var cleaned = text.trim();
    if (!cleaned) return null;

    // إزالة المسافات والأرقام والرموز — نحسب نسبة الحروف فقط
    var lettersOnly = cleaned.replace(/[^a-zA-Z\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g, '');

    if (lettersOnly.length === 0) return null;

    var arabicMatches = cleaned.match(ARABIC_RANGE_GLOBAL);
    var arabicCount = arabicMatches ? arabicMatches.length : 0;
    var ratio = arabicCount / lettersOnly.length;

    if (ratio > 0.3) return 'rtl';   // أكثر من 30% عربي → فرض RTL
    if (ratio > 0) return 'auto';    // 0-30% عربي → نترك المتصفح يقرر
    return null;                     // 0% عربي → لا نلمس العنصر
  }

  /**
   * فحص سريع هل النص يحتوي حروف عربية
   * @param {string} text
   * @returns {boolean}
   */
  function hasArabicContent(text) {
    if (!text || typeof text !== 'string') return false;
    // استخدام regex بدون g flag — لا يتأثر بـ lastIndex
    return ARABIC_RANGE.test(text);
  }

  /**
   * حساب نسبة الحروف العربية في نص
   * @param {string} text
   * @returns {number} نسبة من 0 إلى 1
   */
  function getArabicRatio(text) {
    if (!text || typeof text !== 'string') return 0;

    var lettersOnly = text.replace(/[^a-zA-Z\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g, '');
    if (lettersOnly.length === 0) return 0;

    var arabicMatches = text.match(ARABIC_RANGE_GLOBAL);
    var arabicCount = arabicMatches ? arabicMatches.length : 0;

    return arabicCount / lettersOnly.length;
  }

  /**
   * #50: فحص هل الصفحة مترجمة عبر أداة ترجمة (Google Translate, Edge Translator, إلخ)
   * @returns {boolean}
   */
  function isPageTranslated() {
    try {
      var html = document.documentElement;
      if (!html) return false;

      // 1. كلاسات أدوات الترجمة الشهيرة
      if (html.classList.contains('translated-rtl') ||
          html.classList.contains('translated-ltr') ||
          html.classList.contains('translated') ||
          (document.body && (document.body.classList.contains('translated-rtl') ||
                             document.body.classList.contains('translated-ltr') ||
                             document.body.classList.contains('translated')))) {
        return true;
      }

      // 2. سمات محددة للمترجمات (تتضمن بقايا Edge Translator بعد انتهاء _mstmutation)
      if (html.hasAttribute('data-google-lang') ||
          html.hasAttribute('_mstmutation') ||
          html.hasAttribute('data-translated') ||
          (document.body && (document.body.hasAttribute('data-google-lang') ||
                             document.body.hasAttribute('_mstmutation') ||
                             document.body.hasAttribute('data-translated')))) {
        return true;
      }

      // 3. عناصر وبانرات محقونة من Google / Edge Translate
      if (document.querySelector('font.goog-text-highlight, .goog-te-banner-frame, iframe.goog-te-banner-frame, [_msthash], [_msttexthash]')) {
        return true;
      }
    } catch (e) { /* ignore */ }

    return false;
  }

  /**
   * فحص سريع هل الصفحة تبدو كموقع عربي أصلي
   * يفحص عدة مؤشرات: HTML attributes + CSS direction + هيكل الصفحة
   * @returns {boolean}
   */
  function isLikelyArabicNativeSite() {
    // #50: إذا كانت الصفحة مترجمة بأداة ترجمة — فليست موقعاً عربياً أصلياً وتحتاج إصلاحاتنا
    if (isPageTranslated()) return false;

    // 1. فحص HTML dir
    var htmlDir = document.documentElement.getAttribute('dir');
    if (htmlDir === 'rtl' || htmlDir === 'RTL') return true;

    // 2. فحص body direction عبر getComputedStyle (أدق من lang وحده)
    var bodyDirLtr = false;
    try {
      var bodyStyle = document.body ? getComputedStyle(document.body) : null;
      if (bodyStyle && bodyStyle.direction === 'rtl') return true;
      if (bodyStyle && bodyStyle.direction === 'ltr') bodyDirLtr = true;
    } catch (e) { /* ignore */ }

    // 3. فحص HTML lang — إذا صُمم الموقع كـ RTL (ليس صفحة <html lang="ar"> مرسومة LTR)
    var htmlLang = (document.documentElement.getAttribute('lang') || '').toLowerCase();
    var rtlLangs = ['ar', 'he', 'fa', 'ur', 'ku', 'ps', 'ckb', 'sd', 'ug'];
    for (var i = 0; i < rtlLangs.length; i++) {
      if (htmlLang.startsWith(rtlLangs[i]) && !bodyDirLtr) return true;
    }

    // 4. فحص وجود CSS rules صريحة لـ html/body مع direction: rtl
    try {
      var sheets = document.styleSheets;
      for (var s = 0; s < Math.min(sheets.length, 20); s++) {
        try {
          var rules = sheets[s].cssRules;
          if (!rules) continue;
          for (var r = 0; r < Math.min(rules.length, 50); r++) {
            var rule = rules[r];
            if (rule.style && rule.style.direction === 'rtl' && rule.selectorText) {
              if (/^(?:html|body)(?:[\s,{.:#\[]|$)/i.test(rule.selectorText.trim())) {
                return true;
              }
            }
          }
        } catch (e) { /* cross-origin stylesheets */ }
      }
    } catch (e) { /* ignore */ }

    return false;
  }

  /**
   * استخراج نص مرئي من حاوية عبر TreeWalker مع تخطي script/style/code/pre
   */
  function sampleVisibleText(root, maxChars) {
    if (!root) return '';
    try {
      if (typeof document.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
        var chunks = [];
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
        var current;
        var total = 0;
        var cap = maxChars * 3;
        while ((current = walker.nextNode())) {
          var val = current.nodeValue;
          if (!val || !val.trim()) continue;
          var parent = current.parentElement;
          if (parent && parent.closest) {
            if (parent.closest('script, style, noscript, template, code, pre, svg')) continue;
          }
          chunks.push(val.trim());
          total += val.length;
          if (total >= cap) break;
        }
        var joined = chunks.join(' ');
        if (joined.length <= maxChars) return joined;
        var slice = Math.floor(maxChars / 3);
        var mid = Math.floor(joined.length / 2);
        return joined.slice(0, slice) + ' ' + joined.slice(mid - Math.floor(slice / 2), mid + Math.ceil(slice / 2)) + ' ' + joined.slice(-slice);
      }
    } catch (e) { /* ignore */ }

    var fallback = (root.textContent || '');
    return fallback.length > maxChars ? fallback.substring(0, maxChars) : fallback;
  }

  /**
   * حساب نسبة العربية في الصفحة كاملة
   * يأخذ عينة متوازنة من المحتوى الرئيسي قبل الشريط الجانبي والسكريبتات
   * @param {boolean} forceRefresh - تجاهل الكاش
   * @returns {number} نسبة من 0 إلى 1
   */
  function getPageArabicRatio(forceRefresh) {
    if (!forceRefresh && !_cachedPageRatioDirty && _cachedPageRatio !== null) {
      return _cachedPageRatio;
    }

    var textSources = [];
    textSources.push(document.title || '');

    var metaDesc = document.querySelector('meta[name="description"]');
    textSources.push(metaDesc ? (metaDesc.getAttribute('content') || '') : '');

    var metaOgTitle = document.querySelector('meta[property="og:title"]');
    textSources.push(metaOgTitle ? (metaOgTitle.getAttribute('content') || '') : '');

    var metaOgDesc = document.querySelector('meta[property="og:description"]');
    textSources.push(metaOgDesc ? (metaOgDesc.getAttribute('content') || '') : '');

    var htmlEl = document.querySelector('html');
    textSources.push(htmlEl ? (htmlEl.getAttribute('lang') || '') : '');

    try {
      var mainRoot = document.querySelector('main, [role="main"], article') || document.body;
      var bodySample = sampleVisibleText(mainRoot, 5000);
      if (!bodySample && mainRoot !== document.body && document.body) {
        bodySample = sampleVisibleText(document.body, 5000);
      }
      textSources.push(bodySample);
    } catch (e) { /* ignore */ }

    var allText = textSources.join(' ');
    _cachedPageRatio = getArabicRatio(allText);
    _cachedPageRatioDirty = false;
    return _cachedPageRatio;
  }

  /**
   * هل نفعل RTL على هذه الصفحة؟
   * @param {number} threshold - عتبة الكشف (افتراضي 0.15 = 15%)
   * @returns {boolean}
   */
  function shouldActivate(threshold) {
    threshold = typeof threshold === 'number' ? threshold : 0.15;

    // #50: إذا كانت الصفحة مترجمة، نفعّل الإضافة إذا كان فيها أي محتوى عربي
    if (isPageTranslated()) {
      var transRatio = getPageArabicRatio();
      return transRatio > 0.02 || hasArabicContent(document.body ? document.body.textContent || '' : '');
    }

    // ⚠️ إذا الصفحة أصلاً RTL — لا نتدخل أبداً
    if (isLikelyArabicNativeSite()) return false;

    var ratio = getPageArabicRatio();
    return ratio >= threshold;
  }

  /**
   * تصفية الكاش
   */
  function invalidateCache() {
    _cachedPageRatioDirty = true;
    _cachedPageRatio = null;
  }

  // #10: توحيد الأسلوب — استخدام var بدل const/let للاتساق مع بقية الملفات
  // تصدير
  window.FluentRTL.detector = {
    detectDirection: detectDirection,
    hasArabicContent: hasArabicContent,
    getArabicRatio: getArabicRatio,
    getPageArabicRatio: getPageArabicRatio,
    shouldActivate: shouldActivate,
    isLikelyArabicNativeSite: isLikelyArabicNativeSite,
    isPageTranslated: isPageTranslated,
    invalidateCache: invalidateCache,
    ARABIC_RANGE: ARABIC_RANGE_GLOBAL
  };
})();
