/**
 * lib/bidi-fix.js — إصلاح النصوص المختلطة BiDi
 *
 * يوفر:
 * - applyBidiFix(root): تطبيق RTL على العناصر النصية داخل root
 * - revertBidiFix(root): إزالة كل التغييرات
 * - processElement(el): معالجة عنصر واحد
 *
 * النهج: Text-Only RTL — لا نلمس layout المواقع
 */
(function () {
  'use strict';

  window.FluentRTL = window.FluentRTL || {};

  var detector = window.FluentRTL.detector;

  // === العناصر المستهدفة ===
  // ⚠️ لا نضمّن div أو span العامة — عناصر هيكلية تسبب كسر layout عند dir="rtl"
  var TEXT_SELECTORS = [
    'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'li', 'td', 'th', 'blockquote', 'figcaption',
    'label', 'summary', 'caption', 'dt', 'dd',
    'a',
    'span',
    '[role="article"]', '[role="paragraph"]',
    '[role="listitem"]', '[role="heading"]',
    '[role="textbox"]', '[role="document"]',
    'article', 'section'
  ].join(', ');

  // === عناصر القوائم ===
  // #37: ul/ol ليست في TEXT_SELECTORS (لا نص مباشر) لكنها تحتاج dir=rtl
  // حتى تنقلب النقاط إلى اليمين — تُعالج بمنطق خاص يفحص المحتوى العربي
  var LIST_SELECTORS = 'ul, ol';

  // #43: وسوم «فقرة» — تُوسم بالغالبية حتى بدون نص مباشر
  // (بنى مثل p > ms-cmark-node > span لا تحتوي نصاً مباشراً في p)
  var PARAGRAPH_TAGS = {
    P: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1,
    LI: 1, BLOCKQUOTE: 1, TD: 1, TH: 1, DD: 1, DT: 1,
    CAPTION: 1, FIGCAPTION: 1, SUMMARY: 1, LABEL: 1
  };

  // === العناصر المستثناة ===
  var EXCLUDE_SELECTORS = [
    'code', 'pre', 'kbd', 'samp', 'var',
    'svg', 'canvas', 'video', 'audio', 'iframe',
    'mat-icon', '.google-symbols', '.luminous-icon',
    '.material-icons', '.material-icons-outlined', '.material-icons-round', '.material-icons-sharp',
    '.material-symbols-outlined', '.material-symbols-rounded', '.material-symbols-sharp',
    '[class*="material-icons"]', '[class*="material-symbols"]',
    '.fa', '.fas', '.far', '.fab', '.fal', '.fad',
    '.fa-solid', '.fa-regular', '.fa-brands', '.fa-light', '.fa-duotone',
    '.monaco-editor', '[contenteditable]',
    'script', 'style', 'noscript', 'template',
    'input', 'textarea', 'select', 'button',
    '[data-fluent-rtl-skip]',
    '[data-fluent-rtl-conflict]',
    '[data-sd-animate]',
    '[class*="CodeMirror"]', '.cm-editor',
    '[class*="highlight"]',
    '[class*="prism"]',
    // #33: استثناء ذكي لكتل الرياضيات — المعادلات تبقى LTR دائماً
    '[class*="katex"]', '[class*="KaTeX"]',
    '[class*="math"]', '[class*="MathJax"]', '[class*="mathjax"]',
    '[class*="math-inline"]', '[class*="math-display"]',
    '.ace_editor', '[class*="ace_"]', '[class*="ace-editor"]',
    '[class*="emoji"]',
    '.badge', '.tag-label',
    '[class*="breadcrumb"]',
    '[class*="pagination"]',
    '[class*="tooltip"]', '[class*="Tooltip"]',
    'img', 'picture', 'source',
    // #49: استثناء حاويات واقتراحات البحث لمنع تفكيك وانقلاب نصوص الإكمال التلقائي
    '.sbqs_c', '[class*="sbqs_"]',
    '.sbsb_c', '[class*="sbsb_"]',
    '.sbdd_a', '.sbdd_b',
    '[class*="SearchboxComponentSuggestion"]',
    '[class*="searchbox-suggestion"]',
    '#suggestions'
  ].join(', ');

  var DEEP_ANCESTOR_EXCLUDE = 'pre, code, kbd, samp, var, svg, mat-icon, .google-symbols, .luminous-icon, ' +
    '.monaco-editor, .cm-editor, .ace_editor, .CodeMirror, .katex, .MathJax, ' +
    '.material-icons, .material-symbols-outlined, .material-symbols-rounded, .material-symbols-sharp, ' +
    '[contenteditable], .sbqs_c, [class*="sbqs_"], [class*="SearchboxComponentSuggestion"], .sbsb_c, #suggestions';

  // كاش للنتائج السابقة — تجنب إعادة الفحص
  var _excludedCache = new WeakMap();
  var _excludedCacheVersion = 1;

  // #6: كاش منفصل لنتائج isSafeToApplyRTL — تجنب إعادة استدعاء getComputedStyle
  var _safeCache = new WeakMap();
  var _safeCacheVersion = 1;

  // سمة لتعليم العناصر المعالجة
  var MARKER_ATTR = 'data-fluent-rtl-dir';
  var ORIGINAL_DIR_ATTR = 'data-fluent-rtl-original-dir';
  var ORIGINAL_STYLE_ATTR = 'data-fluent-rtl-original-style';
  var INPUT_MARKER_ATTR = 'data-fluent-rtl-input';

  // حدود الأداء
  var MAX_ELEMENTS = 10000;
  var BATCH_SIZE = 500;

  /**
   * فحص سريع وخفيف هل العنصر مستثنى
   * لا يستخدم getComputedStyle — للفلترة الأولى فقط
   * @param {Element} el
   * @returns {boolean|null}
   */
  function isExcludedLight(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;

    // فحص الكاش
    var cached = _excludedCache.get(el);
    if (cached === _excludedCacheVersion) return true;
    if (cached === -_excludedCacheVersion) return false;

    // فحص مسبق لسمة التجاهل (تسمح للـ MARKER_ATTR بإعادة التقييم والترقية من auto)
    if (el.hasAttribute('data-fluent-rtl-skip')) return true;
    if (el.hasAttribute('data-fluent-rtl-conflict')) return true;

    // فحص اسم التاغ
    var tag = el.tagName.toLowerCase();
    var excludedTags = ['code', 'pre', 'kbd', 'samp', 'var', 'svg', 'canvas',
      'video', 'audio', 'iframe', 'script', 'style', 'noscript', 'template',
      'input', 'textarea', 'select', 'button', 'img', 'picture', 'source'];
    for (var i = 0; i < excludedTags.length; i++) {
      if (tag === excludedTags[i]) {
        _excludedCache.set(el, _excludedCacheVersion);
        return true;
      }
    }

    // فحص contenteditable
    if (el.isContentEditable || el.getAttribute('contenteditable')) {
      _excludedCache.set(el, _excludedCacheVersion);
      return true;
    }

    return null; // يحتاج فحص أعمق
  }

  /**
   * فحص عميق هل العنصر مستثنى
   * يستخدم closest() للفحص الهرمي
   * @param {Element} el
   * @returns {boolean}
   */
  function isExcludedDeep(el) {
    if (!el) return true;

    try {
      if (el.matches && el.matches(EXCLUDE_SELECTORS)) {
        _excludedCache.set(el, _excludedCacheVersion);
        return true;
      }

      // فحص هل العنصر داخل عنصر مستثنى (فحص أب واحد فقط — أرخص)
      var parent = el.parentElement;
      if (parent && parent.matches && parent.matches(EXCLUDE_SELECTORS)) {
        _excludedCache.set(el, _excludedCacheVersion);
        return true;
      }

      if (el.closest && el.closest(DEEP_ANCESTOR_EXCLUDE)) {
        _excludedCache.set(el, _excludedCacheVersion);
        return true;
      }
    } catch (e) {
      return true;
    }

    _excludedCache.set(el, -_excludedCacheVersion);
    return false;
  }

  /**
   * فحص شامل هل العنصر مستثنى
   * @param {Element} el
   * @returns {boolean}
   */
  function isExcluded(el) {
    var light = isExcludedLight(el);
    if (light !== null) return light;
    return isExcludedDeep(el);
  }

  /**
   * فحص هل العنصر يحتوي نص مباشر (ليس فقط عناصر فرعية)
   * @param {Element} el
   * @returns {boolean}
   */
  function hasDirectText(el) {
    for (var i = 0; i < el.childNodes.length; i++) {
      var node = el.childNodes[i];
      if (node.nodeType === Node.TEXT_NODE && node.textContent.trim().length > 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * فحص هل العنصر يحتوي نص عربي فعلي
   * @param {Element} el
   * @returns {boolean}
   */
  function hasArabicTextContent(el) {
    var text = el.textContent || '';
    return text.length > 0 && detector.hasArabicContent(text);
  }

  /**
   * #6: فحص آمن لـ display/transform بدون استدعاء getComputedStyle غير ضروري
   * يتحقق أولاً من الـ style inline قبل اللجوء لـ getComputedStyle
   * يُخزّن النتائج في كاش لتجنب إعادة الاستدعاء
   *
   * @param {Element} el
   * @returns {boolean}
   */
  function isSafeToApplyRTL(el) {
    // فحص الكاش أولاً
    var cached = _safeCache.get(el);
    if (cached !== undefined && cached.version === _safeCacheVersion) {
      return cached.safe;
    }

    var safe = _computeSafeToApplyRTL(el);
    _safeCache.set(el, { safe: safe, version: _safeCacheVersion });
    return safe;
  }

  function _computeSafeToApplyRTL(el) {
    try {
      var getCS = (typeof window !== 'undefined' && window.getComputedStyle) ? window.getComputedStyle : (typeof getComputedStyle !== 'undefined' ? getComputedStyle : null);
      if (!getCS) return true;
      var style = getCS(el);
      var display = style.display;

      // ❌ لا تلمس عناصر Flexbox — ما عدا قوائم ul/ol العمودية (مثل ChatGPT List-bYalj1)
      if (display === 'flex' || display === 'inline-flex') {
        var tag = el.tagName ? el.tagName.toUpperCase() : '';
        var flexDir = style.flexDirection || '';
        if (!((tag === 'UL' || tag === 'OL') && (flexDir === 'column' || flexDir === 'column-reverse'))) {
          return false;
        }
      }

      // ❌ لا تلمس عناصر Grid — dir يقلب grid-auto-flow
      if (display === 'grid' || display === 'inline-grid') {
        return false;
      }

      // ❌ لا تلمس عناصر table-row/table-header-group إلخ (مع السماح لخلايا td/th العربية)
      var tagForCell = el.tagName ? el.tagName.toUpperCase() : '';
      if (display === 'table-row' || display === 'table-row-group' ||
          display === 'table-header-group' || display === 'table-footer-group' ||
          display === 'table-column' || display === 'table-column-group' ||
          (display === 'table-cell' && tagForCell !== 'TD' && tagForCell !== 'TH')) {
        return false;
      }

      // ❌ لا تلمس عناصر position: fixed بـ z-index عالي (overlay)
      var position = style.position;
      if (position === 'fixed') {
        var zIndex = parseInt(style.zIndex, 10);
        if (!isNaN(zIndex) && zIndex > 100) return false;
      }

      // ❌ لا تلمس عناصر عليها transform (تتعارض مع RTL)
      var transform = style.transform;
      if (transform && transform !== 'none') return false;

      return true;
    } catch (e) {
      return false;
    }
  }

  var UI_LIST_ANCESTOR_EXCLUDE = '#user-repositories-list, [class*="repo-list"], [data-filterable-for], ' +
    '[role="navigation"], nav, header, footer, aside, [data-testid="sidebar"]';

  function isUiOrCardList(el) {
    if (!el) return true;
    var role = el.getAttribute && el.getAttribute('role');
    if (role === 'menu' || role === 'menubar' || role === 'tablist' || role === 'navigation') return true;
    if (el.closest && el.closest(UI_LIST_ANCESTOR_EXCLUDE)) return true;
    // قوائم البطاقات غير النصية (مثل بطاقات المستودعات التي تحوي عناوين h1..h4 أو <article> أو نموذج)
    try {
      if (el.querySelector && el.querySelector(':scope > li > h1, :scope > li > h2, :scope > li > h3, :scope > li > h4, :scope > li article, :scope > li [itemprop="name codeRepository"]')) {
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  /**
   * #37: معالجة قائمة — تُقلب إلى RTL فقط إذا كان محتواها عربياً بغالبية واضحة وليست قائمة بطاقات/تنقل
   * @param {Element} el
   */
  function processListEl(el) {
    if (!el || el.hasAttribute(MARKER_ATTR) || el.hasAttribute('data-fluent-rtl-skip') || el.hasAttribute('data-fluent-rtl-conflict')) return;
    if (isUiOrCardList(el)) return;

    // فلتر الأمان
    if (!isSafeToApplyRTL(el)) return;

    var text = el.textContent || '';
    if (!text.trim() || !detector.hasArabicContent(text)) return;

    // جمع عناصر li المباشرة وفحص أن أغلبها عربية وليس عنصراً عرضياً واحداً
    var items = [];
    try {
      items = Array.prototype.slice.call(el.querySelectorAll(':scope > li'));
    } catch (e) {
      items = el.children ? Array.prototype.slice.call(el.children).filter(function (c) { return c.tagName === 'LI'; }) : [];
    }
    if (items.length === 0) return;

    var nonEmptyCount = 0;
    var rtlItemCount = 0;
    for (var i = 0; i < items.length; i++) {
      var itemText = (items[i].textContent || '').trim();
      if (!itemText) continue;
      nonEmptyCount++;
      var itemDir = detector.detectDirection(itemText);
      if (itemDir === 'rtl' || (itemDir === 'auto' && detector.hasArabicContent(itemText) && items.length <= 2)) {
        rtlItemCount++;
      }
    }
    if (nonEmptyCount === 0) return;

    var aggregateDir = detector.detectDirection(text);
    if (aggregateDir !== 'rtl' || (rtlItemCount / nonEmptyCount) < 0.5) {
      return;
    }

    var originalDir = el.getAttribute('dir') || '';
    el.setAttribute(ORIGINAL_DIR_ATTR, originalDir);
    el.setAttribute(MARKER_ATTR, 'rtl');
    el.setAttribute('dir', 'rtl');
    el.style.setProperty('unicode-bidi', 'isolate', '');
  }

  /**
   * معالجة جدول — يُقلب إلى RTL فقط إذا غلب المحتوى العربي على خلاياه ولم يكن جدول تخطيط
   * @param {Element} el
   */
  function processTableEl(el) {
    if (!el || el.hasAttribute(MARKER_ATTR) || el.hasAttribute('data-fluent-rtl-skip') || el.hasAttribute('data-fluent-rtl-conflict')) return;
    if (isExcluded(el)) return;
    if (el.closest && el.closest('nav, header, footer, aside')) return;
    if (!el.querySelector || !el.querySelector('th, td')) return;

    var text = el.textContent || '';
    if (!text.trim() || detector.detectDirection(text) !== 'rtl') return;

    var originalDir = el.getAttribute('dir') || '';
    el.setAttribute(ORIGINAL_DIR_ATTR, originalDir);
    el.setAttribute(MARKER_ATTR, 'rtl');
    el.setAttribute('dir', 'rtl');
  }

  /**
   * معالجة كل القوائم داخل جذر معين
   * @param {Element|Document} root
   */
  function processListsIn(root) {
    if (!root || !root.querySelectorAll) return;
    var lists = root.querySelectorAll(LIST_SELECTORS);
    for (var i = 0; i < lists.length; i++) {
      processListEl(lists[i]);
    }
  }

  function processTablesIn(root) {
    if (!root || !root.querySelectorAll) return;
    var tables = root.querySelectorAll('table');
    for (var i = 0; i < tables.length; i++) {
      processTableEl(tables[i]);
    }
  }

  /**
   * حفظ أنماط CSS المباشرة الأصلية لحقل الإدخال قبل تعديلها
   * @param {Element} el
   */
  function saveInputStyles(el) {
    if (!el || !el.style) return;
    try {
      var origStyles = {
        direction: el.style.getPropertyValue('direction') || '',
        directionPriority: el.style.getPropertyPriority('direction') || '',
        textAlign: el.style.getPropertyValue('text-align') || '',
        textAlignPriority: el.style.getPropertyPriority('text-align') || '',
        unicodeBidi: el.style.getPropertyValue('unicode-bidi') || '',
        unicodeBidiPriority: el.style.getPropertyPriority('unicode-bidi') || ''
      };
      el.setAttribute(ORIGINAL_STYLE_ATTR, JSON.stringify(origStyles));
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * استعادة أنماط CSS المباشرة الأصلية لحقل الإدخال
   * @param {Element} el
   */
  function restoreInputStyles(el) {
    if (!el || !el.style) return;
    var savedStyleStr = el.getAttribute(ORIGINAL_STYLE_ATTR);
    if (savedStyleStr) {
      try {
        var savedStyles = JSON.parse(savedStyleStr);
        if (savedStyles.direction) {
          el.style.setProperty('direction', savedStyles.direction, savedStyles.directionPriority || '');
        } else {
          el.style.removeProperty('direction');
        }
        if (savedStyles.textAlign) {
          el.style.setProperty('text-align', savedStyles.textAlign, savedStyles.textAlignPriority || '');
        } else {
          el.style.removeProperty('text-align');
        }
        if (savedStyles.unicodeBidi) {
          el.style.setProperty('unicode-bidi', savedStyles.unicodeBidi, savedStyles.unicodeBidiPriority || '');
        } else {
          el.style.removeProperty('unicode-bidi');
        }
      } catch (e) {
        el.style.removeProperty('direction');
        el.style.removeProperty('text-align');
        el.style.removeProperty('unicode-bidi');
      }
      el.removeAttribute(ORIGINAL_STYLE_ATTR);
    } else {
      el.style.removeProperty('direction');
      el.style.removeProperty('text-align');
      el.style.removeProperty('unicode-bidi');
    }
  }

  /**
   * معالجة حقل إدخال (input / textarea / contenteditable)
   * يضبط الاتجاه ديناميكياً بناءً على نسبة المحتوى العربي
   * حتى وإن بدأت الجملة بكلمة إنجليزية (مثل: System Partitions في المعلومات...)
   * @param {Element} el
   */
  function handleInputElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return;

    var tagName = el.tagName ? el.tagName.toUpperCase() : '';
    var isInput = tagName === 'INPUT' || tagName === 'TEXTAREA';
    var isEditable = el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '';
    if (!isInput && !isEditable) return;

    if (tagName === 'INPUT') {
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'password' || type === 'email' || type === 'url' || type === 'tel' || type === 'number') {
        return;
      }
    }

    var text = isInput ? (el.value || '') : (el.innerText || el.textContent || '');
    var trimmed = text.trim();

    if (!trimmed) {
      if (el.hasAttribute(INPUT_MARKER_ATTR)) {
        var originalDir = el.getAttribute(ORIGINAL_DIR_ATTR);
        if (originalDir !== null && originalDir !== '') {
          el.setAttribute('dir', originalDir);
        } else {
          el.removeAttribute('dir');
        }
        el.removeAttribute(INPUT_MARKER_ATTR);
        el.removeAttribute(ORIGINAL_DIR_ATTR);
        restoreInputStyles(el);
      }
      return;
    }

    if (!el.hasAttribute(ORIGINAL_DIR_ATTR)) {
      el.setAttribute(ORIGINAL_DIR_ATTR, el.getAttribute('dir') || '');
    }

    if (!el.hasAttribute(ORIGINAL_STYLE_ATTR)) {
      saveInputStyles(el);
    }

    // في المحررات الغنية ذات الكتل المتعددة (ProseMirror / TipTap / Lexical)، نضبط الفقرات الفرعية
    if (isEditable && el.querySelector && el.querySelector('p, li, blockquote, h1, h2, h3, h4, h5, h6')) {
      var blocks = el.querySelectorAll('p, li, blockquote, h1, h2, h3, h4, h5, h6');
      for (var bi = 0; bi < blocks.length; bi++) {
        var bText = (blocks[bi].textContent || '').trim();
        if (!bText) continue;
        var bDir = detector.detectDirection(bText);
        if (bDir === 'rtl') {
          blocks[bi].setAttribute('dir', 'rtl');
        } else if (bDir === null && /[a-zA-Z]/.test(bText)) {
          blocks[bi].setAttribute('dir', 'ltr');
        } else {
          blocks[bi].setAttribute('dir', 'auto');
        }
      }
      return;
    }

    var dir = detector.detectDirection(trimmed);
    var hasArabic = detector.hasArabicContent(trimmed);

    // إذا كانت النسبة عربية غالبة (>30%) أو نص هجين فيه عربي مع كلمات إنجليزية أولى في إدخال سطري
    if (dir === 'rtl' || (dir === 'auto' && hasArabic)) {
      el.setAttribute('dir', 'rtl');
      el.setAttribute(INPUT_MARKER_ATTR, 'rtl');
      el.style.setProperty('direction', 'rtl', 'important');
      el.style.setProperty('text-align', 'right', 'important');
      el.style.setProperty('unicode-bidi', 'isolate', 'important');
    } else {
      // إنجليزي خالص أو لا عربي فيه
      el.setAttribute('dir', 'ltr');
      el.setAttribute(INPUT_MARKER_ATTR, 'ltr');
      el.style.setProperty('direction', 'ltr', 'important');
      el.style.setProperty('text-align', 'left', 'important');
      el.style.setProperty('unicode-bidi', 'isolate', 'important');
    }
  }

  /**
   * معالجة كل حقول الإدخال داخل جذر معين
   * @param {Element|Document} root
   */
  function processInputsIn(root) {
    if (!root || !root.querySelectorAll) return;
    var inputs = root.querySelectorAll('textarea, input, [contenteditable="true"], [contenteditable=""]');
    for (var i = 0; i < inputs.length; i++) {
      handleInputElement(inputs[i]);
    }
  }

  function restoreMarkedElement(el) {
    var originalDir = el.getAttribute(ORIGINAL_DIR_ATTR) || '';
    if (originalDir) {
      el.setAttribute('dir', originalDir);
    } else {
      el.removeAttribute('dir');
    }
    if (el.style && el.style.getPropertyValue('unicode-bidi')) {
      el.style.removeProperty('unicode-bidi');
    }
    el.removeAttribute(MARKER_ATTR);
    el.removeAttribute(ORIGINAL_DIR_ATTR);
  }

  /**
   * معالجة عنصر واحد
   * @param {Element} el
   * @param {boolean} skipDirectTextCheck - تخطي فحص النص المباشر
   */
  function processElement(el, skipDirectTextCheck) {
    if (!el || isExcluded(el)) return;

    // عدم عزل span المفردة داخل كتل النص (يمنع كسر أقواس Gemini وتفكيك كلمات Grok)
    if (el.tagName && el.tagName.toUpperCase() === 'SPAN' && el.parentElement && el.parentElement.closest) {
      if (el.parentElement.closest('p, h1, h2, h3, h4, h5, h6, li, blockquote, td, th, dd, dt')) {
        return;
      }
    }

    var currentMarker = el.getAttribute(MARKER_ATTR);

    // ⚠️ فلتر الأمان — لا نطبق dir على عناصر flex/grid أو حاويات هيكلية
    if (!isSafeToApplyRTL(el)) return;

    var text = el.textContent || '';
    if (!text.trim() || !detector.hasArabicContent(text)) {
      if (currentMarker) {
        restoreMarkedElement(el);
      }
      return;
    }

    // ⚠️ فلتر النص المباشر
    if (!skipDirectTextCheck && !hasDirectText(el)) return;

    var dir = detector.detectDirection(text);
    if (!dir) {
      if (currentMarker) restoreMarkedElement(el);
      return;
    }

    if (currentMarker === 'rtl' && dir === 'rtl') {
      if (el.getAttribute('dir') !== 'rtl') el.setAttribute('dir', 'rtl');
      if (el.style.getPropertyValue('unicode-bidi') !== 'isolate') {
        el.style.setProperty('unicode-bidi', 'isolate', '');
      }
      return;
    }

    // إذا كان موسوماً بـ auto والاتجاه الجديد ليس rtl → لا داعي لإعادة العمل
    if (currentMarker === 'auto' && dir !== 'rtl') return;

    // حفظ القيمة الأصلية
    if (!el.hasAttribute(ORIGINAL_DIR_ATTR)) {
      var originalDir = el.getAttribute('dir') || '';
      el.setAttribute(ORIGINAL_DIR_ATTR, originalDir);
    }
    el.setAttribute(MARKER_ATTR, dir);

    // تطبيق الاتجاه
    if (dir === 'rtl') {
      el.setAttribute('dir', 'rtl');
      el.style.setProperty('unicode-bidi', 'isolate', '');
    } else if (dir === 'auto') {
      el.setAttribute('dir', 'auto');
    }
  }

  /**
   * تطبيق RTL على كل العناصر النصية
   * @param {Element|Document} root - العنصر الجذر
   * @param {Function} onComplete - دالة تُستدعى عند الانتهاء
   */
  function applyBidiFix(root, onComplete) {
    root = root || document;
    if (!root.querySelectorAll) return;

    // تفعيل كاش جديد
    _excludedCacheVersion++;
    _safeCacheVersion++;

    var elements = root.querySelectorAll(TEXT_SELECTORS);
    var total = Math.min(elements.length, MAX_ELEMENTS);

    var processed = 0;

    function processBatch() {
      var end = Math.min(processed + BATCH_SIZE, total);

      for (var i = processed; i < end; i++) {
        var el = elements[i];
        if (hasDirectText(el)) {
          processElement(el);
        } else if (PARAGRAPH_TAGS[el.tagName] && isParagraphWithArabic(el)) {
          // #43: فقرة بلا نص مباشر (بنية متداخلة) — تُوسم ببالغية النسبة
          processElement(el, true);
        }
      }

      processed = end;

      if (processed < total) {
        requestAnimationFrame(processBatch);
      } else {
        // #37: معالجة القوائم والجداول بعد العناصر النصية
        processListsIn(root);
        processTablesIn(root);
        // معالجة حقول الإدخال الأولية
        processInputsIn(root);
        if (typeof onComplete === 'function') {
          onComplete();
        }
      }
    }

    processBatch();
  }

  /**
   * إزالة كل تغييرات RTL
   * @param {Element|Document} root
   */
  function revertBidiFix(root) {
    root = root || document;
    if (!root.querySelectorAll) return;

    // تصفية الكاش
    _excludedCache = new WeakMap();
    _excludedCacheVersion++;
    _safeCache = new WeakMap();
    _safeCacheVersion++;

    var elements = root.querySelectorAll('[' + MARKER_ATTR + ']');

    elements.forEach(function (el) {
      var originalDir = el.getAttribute(ORIGINAL_DIR_ATTR) || '';
      if (originalDir) {
        el.setAttribute('dir', originalDir);
      } else {
        el.removeAttribute('dir');
      }

      if (el.style.getPropertyValue('unicode-bidi')) {
        el.style.removeProperty('unicode-bidi');
      }

      el.removeAttribute(MARKER_ATTR);
      el.removeAttribute(ORIGINAL_DIR_ATTR);
    });

    // استعادة حقول الإدخال
    var inputElements = root.querySelectorAll('[' + INPUT_MARKER_ATTR + ']');
    inputElements.forEach(function (el) {
      var originalDir = el.getAttribute(ORIGINAL_DIR_ATTR) || '';
      if (originalDir) {
        el.setAttribute('dir', originalDir);
      } else {
        el.removeAttribute('dir');
      }
      el.removeAttribute(INPUT_MARKER_ATTR);
      el.removeAttribute(ORIGINAL_DIR_ATTR);
      restoreInputStyles(el);
    });

    var leftoverStyledInputs = root.querySelectorAll('[' + ORIGINAL_STYLE_ATTR + ']');
    leftoverStyledInputs.forEach(function (el) {
      restoreInputStyles(el);
    });
  }

  /**
   * #43: فقرة (p/h1-6/li...) تحمل محتوى عربياً فعلياً — تُوسم بالغالبية
   * حتى لو لم يكن النص مباشراً داخل العنصر (بنى markdown متداخلة)
   * @param {Element} el
   */
  function isParagraphWithArabic(el) {
    var text = el.textContent || '';
    if (!text.trim()) return false;
    return detector.hasArabicContent(text);
  }

  /**
   * معالجة عنصر واحد (واجهة عامة) — يعالج النص والقوائم داخله
   * @param {Element} el
   */
  function processSingleElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return;

    // #37: معالجة قوائم وجداول — العنصر نفسه أو أي ul/ol/table داخله
    try {
      if (el.matches && el.matches(LIST_SELECTORS)) {
        processListEl(el);
      } else if (el.matches && el.matches('table')) {
        processTableEl(el);
      }
    } catch (e) { /* ignore */ }

    try {
      var lists = el.querySelectorAll(LIST_SELECTORS);
      for (var li = 0; li < lists.length; li++) {
        processListEl(lists[li]);
      }
      var tables = el.querySelectorAll('table');
      for (var ti = 0; ti < tables.length; ti++) {
        processTableEl(tables[ti]);
      }
    } catch (e) { /* ignore */ }

    try {
      if (el.matches && el.matches(TEXT_SELECTORS) && hasDirectText(el)) {
        processElement(el, false);
      } else if (el.matches && el.matches(TEXT_SELECTORS) && PARAGRAPH_TAGS[el.tagName] && isParagraphWithArabic(el)) {
        // #43: فقرة بلا نص مباشر
        processElement(el, true);
      }
    } catch (e) { /* ignore */ }

    try {
      var children = el.querySelectorAll(TEXT_SELECTORS);
      children.forEach(function (child) {
        if (hasDirectText(child)) {
          processElement(child, false);
        } else if (PARAGRAPH_TAGS[child.tagName] && isParagraphWithArabic(child)) {
          processElement(child, true);
        }
      });
    } catch (e) { /* ignore */ }
  }

  /**
   * تصفية كاش الاستبعاد والأمان
   */
  function clearExcludedCache() {
    _excludedCache = new WeakMap();
    _excludedCacheVersion++;
    _safeCache = new WeakMap();
    _safeCacheVersion++;
  }

  // تصدير
  window.FluentRTL.bidiFix = {
    apply: applyBidiFix,
    revert: revertBidiFix,
    processElement: processSingleElement,
    processList: processListEl,
    processTable: processTableEl,
    handleInput: handleInputElement,
    processInputs: processInputsIn,
    clearExcludedCache: clearExcludedCache,
    TEXT_SELECTORS: TEXT_SELECTORS,
    EXCLUDE_SELECTORS: EXCLUDE_SELECTORS,
    LIST_SELECTORS: LIST_SELECTORS,
    MARKER_ATTR: MARKER_ATTR,
    INPUT_MARKER_ATTR: INPUT_MARKER_ATTR
  };
})();
