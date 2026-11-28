/**
 * lib/site-profiles.js — إعدادات مخصصة لكل موقع
 *
 * يوفر:
 * - getProfile(hostname): الحصول على إعدادات الموقع
 * - applyProfile(profile): تطبيق إصلاحات الموقع (CSS + selectors)
 * - removeProfile(): إزالة إصلاحات الموقع
 *
 * المواقع المدعومة:
 * - Slack, ChatGPT, Claude, Gemini, NotebookLM, WhatsApp, Perplexity
 * - Grok (grok.com / grok.x.ai), Google AI Studio (aistudio.google.com)
 * - Microsoft Copilot (copilot.com / copilot.microsoft.com), Notion (notion.so / notion.com)
 * - DeepSeek Web (chat.deepseek.com), DeepSeek Harness (127.0.0.1 / localhost)
 * - YouTube, Twitter/X, Facebook, Google, Gmail, Reddit, LinkedIn, GitHub
 *
 * ⚠️ ملاحظة الصيانة:
 * الـ selectors هي CSS/data selectors الخاصة بكل موقع وقد تتغير عند تحديث المواقع.
 * عند فشل profile معين، افحص المحدد في devtools وحدّث الـ targetSelectors هنا.
 *
 * ⚠️ مفاتيح PROFILES:
 * المفتاح الرئيسي يُستخدم كـ fallback match فقط — البحث الفعلي يعتمد على حقل selectors.
 * استخدم أي قيمة وصفية كمفتاح (يفضل أن يكون hostname نموذجي للموقع).
 */
(function () {
  'use strict';

  window.FluentRTL = window.FluentRTL || {};

  var activeProfileId = null;
  var profileStyleEl = null;
  var profileObserver = null;
  var profileTimer = null;
  var appliedElements = [];
  // #39: آخر CSS للـ profile النشط — لإعادة الحقن إذا حذفه التطبيق
  var _lastProfileCss = '';

  // #7: كاش لنتائج getComputedStyle في applyDirectionToElement
  var _displayCache = new WeakMap();

  // === ملفات المواقع ===
  // ⚠️ المفتاح الرئيسي مجرد معرف — البحث يتم عبر حقل selectors
  var PROFILES = {

    'app.slack.com': {
      id: 'slack',
      loadDelay: 8000,
      selectors: ['www.slack.com', 'app.slack.com'],
      targetSelectors: [
        { selector: '.p-rich_text_block', applyTextAlign: true },
        { selector: '.c-message_kit__gutter', applyTextAlign: true, forceRTL: true },
        { selector: '.ql-editor', applyTextAlign: true }
      ],
      css: ''
    },

    'chatgpt.com': {
      id: 'chatgpt',
      streaming: true,
      selectors: ['chatgpt.com', 'chat.openai.com'],
      targetSelectors: [
        { selector: '[id^="prompt-textarea"]', applyTextAlign: false },
        { selector: '#pending-home-input', applyTextAlign: false },
        { selector: '#mobile-composer-prompt', applyTextAlign: false },
        { selector: 'div.ProseMirror[contenteditable="true"]', applyTextAlign: false },
        { selector: 'a[data-sidebar-item="true"]', applyTextAlign: true },
        { selector: 'a[data-interactive-row-link="true"]', applyTextAlign: true },
        { selector: 'a[data-octane-navigation-item]', applyTextAlign: true }
      ],
      css: [
        '/* ChatGPT: فقرات الردود والرسائل أثناء البث المباشر */',
        '.markdown-body p:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '.markdown-body li:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '[data-message-author-role] p:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '[data-message-author-role] li:not([data-fluent-rtl-dir]):not([dir="rtl"]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '.markdown-body p[dir="rtl"], [data-message-author-role] p[dir="rtl"],',
        '.markdown-body li[dir="rtl"], [data-message-author-role] li[dir="rtl"] {',
        '  unicode-bidi: isolate !important;',
        '  text-align: start !important;',
        '}',
        '/* ChatGPT: صندوق الإدخال — الرئيسية والمحادثات والموحد */',
        '[id^="prompt-textarea"][data-fluent-rtl-input="rtl"],',
        '#pending-home-input[data-fluent-rtl-input="rtl"],',
        '#mobile-composer-prompt[data-fluent-rtl-input="rtl"],',
        '[data-composer-editor-host] [contenteditable="true"][data-fluent-rtl-input="rtl"],',
        '[data-octane-lexical-host] [contenteditable="true"][data-fluent-rtl-input="rtl"] {',
        '  direction: rtl !important;',
        '  text-align: right !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '[id^="prompt-textarea"]:not([data-fluent-rtl-input]),',
        '#pending-home-input:not([data-fluent-rtl-input]),',
        '#mobile-composer-prompt:not([data-fluent-rtl-input]),',
        'div.ProseMirror[contenteditable="true"]:not([data-fluent-rtl-input]),',
        '[data-octane-lexical-host] [contenteditable="true"]:not([data-fluent-rtl-input]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* ChatGPT: قوائم flex العمودية وجداول RTL */',
        '.markdown-body ul[data-fluent-rtl-dir="rtl"],',
        '.markdown-body ol[data-fluent-rtl-dir="rtl"] {',
        '  padding-inline-start: 2em !important;',
        '  padding-inline-end: 0 !important;',
        '}',
        '.markdown-body table[data-fluent-rtl-dir="rtl"] {',
        '  direction: rtl !important;',
        '}',
        '/* ChatGPT: إصلاح الكود والمعادلات تبقى LTR */',
        '.markdown-body pre, .markdown-body pre code,',
        '[data-message-author-role] pre, [data-message-author-role] pre code,',
        '.markdown-body .katex, [data-message-author-role] .katex, .katex-display {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '  text-align: left !important;',
        '}',
        '.markdown-body code:not(pre code), [data-message-author-role] code:not(pre code) {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '/* ChatGPT: الشريط الجانبي المختلط */',
        '[data-sidebar-item="true"],',
        'a[data-interactive-row-link="true"],',
        'a[data-interactive-row-link="true"] span,',
        'a[data-octane-navigation-item] {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}'
      ].join('\n')
    },

    'claude.ai': {
      id: 'claude',
      streaming: true,
      loadDelay: 3500,
      selectors: ['claude.ai', 'www.claude.ai'],
      targetSelectors: [
        { selector: '.font-claude-response-body p', applyTextAlign: true },
        { selector: '.font-claude-response-body li', applyTextAlign: true },
        { selector: '.font-claude-response-body blockquote', applyTextAlign: true },
        { selector: '[data-testid="chat-title-button"] span', applyTextAlign: true },
        { selector: 'a[data-dd-action-name="sidebar-project-item"] span', applyTextAlign: true },
        { selector: 'a[data-dd-action-name="sidebar-chat-item"] span', applyTextAlign: true },
        { selector: '.standard-markdown p', applyTextAlign: true },
        { selector: '.standard-markdown li', applyTextAlign: true },
        { selector: '[data-testid="user-message"] p', applyTextAlign: true },
        { selector: '[data-testid="user-message"] li', applyTextAlign: true }
      ],
      css: [
        '/* Claude: فقرات الردود الحية أثناء البث */',
        '.font-claude-response-body p:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '.font-claude-response-body li:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '.standard-markdown p:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '.standard-markdown li:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '[data-testid="user-message"] p:not([data-fluent-rtl-dir]):not([dir="rtl"]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '.font-claude-response-body p[dir="rtl"], .standard-markdown p[dir="rtl"] {',
        '  unicode-bidi: isolate !important;',
        '}',
        '/* Claude: محرر TipTap/ProseMirror */',
        '.tiptap.ProseMirror[contenteditable="true"]:not([data-fluent-rtl-input]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '.tiptap.ProseMirror[contenteditable="true"][data-fluent-rtl-input="rtl"] {',
        '  direction: rtl !important;',
        '  text-align: right !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '/* Claude: حماية عناصر الـ layout */',
        '[data-testid="chat-title-button"] {',
        '  unicode-bidi: isolate;',
        '}',
        '/* Claude: حماية وعرض الشريط الجانبي */',
        'a[data-dd-action-name="sidebar-project-item"],',
        'a[data-dd-action-name="sidebar-chat-item"],',
        'nav a:has([data-fluent-rtl-dir]), nav a[data-fluent-profile-applied] {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* Claude: حماية textarea */',
        'textarea.can-focus {',
        '  unicode-bidi: plaintext;',
        '}',
        '/* Claude: حماية الكود في الردود */',
        '.font-claude-response-body pre,',
        '.standard-markdown pre {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '  text-align: left !important;',
        '}',
        '.font-claude-response-body code,',
        '.standard-markdown code {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '}'
      ].join('\n')
    },

    'gemini.google.com': {
      id: 'gemini',
      streaming: true,
      loadDelay: 3000,
      selectors: ['gemini.google.com'],
      targetSelectors: [
        { selector: '[id^="model-response-message"] p', applyTextAlign: true },
        { selector: '[id^="model-response-message"] li', applyTextAlign: true }
      ],
      css: [
        '/* Gemini: فقرات الردود الحية (استثناء dir="rtl" حتى لا ينكسر حول code مع plaintext) */',
        '[id^="model-response-message"] p:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '[id^="model-response-message"] li:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '.message-content p:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '.message-content li:not([data-fluent-rtl-dir]):not([dir="rtl"]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '[id^="model-response-message"] p[dir="rtl"],',
        '[id^="model-response-message"] li[dir="rtl"],',
        '.message-content p[dir="rtl"],',
        '.message-content li[dir="rtl"],',
        '.markdown p[dir="rtl"],',
        '.markdown li[dir="rtl"] {',
        '  unicode-bidi: isolate !important;',
        '  text-align: start !important;',
        '}',
        '/* Gemini: صندوق الإدخال */',
        'rich-textarea .ql-editor:not([data-fluent-rtl-input]),',
        '.ql-editor.new-input-ui:not([data-fluent-rtl-input]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        'rich-textarea .ql-editor[data-fluent-rtl-input="rtl"],',
        '.ql-editor.new-input-ui[data-fluent-rtl-input="rtl"] {',
        '  direction: rtl !important;',
        '  text-align: right !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '/* Gemini: إصلاح الكود وعزله منعاً لكسر الأقواس */',
        '.message-content pre,',
        '.markdown pre {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '  text-align: left !important;',
        '}',
        '.message-content code:not(pre code),',
        '.markdown code:not(pre code) {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '}'
      ].join('\n')
    },

    'notebooklm.google.com': {
      id: 'notebooklm',
      selectors: ['notebook.google.com', 'notebooklm.google.com'],
      targetSelectors: [
        { selector: 'h1.notebook-title', applyTextAlign: true },
        { selector: 'div.message-text-content p', applyTextAlign: true },
        { selector: 'div.message-text-content li', applyTextAlign: true }
      ],
      css: [
        '/* NotebookLM: حقول الإدخال */',
        'textarea.query-box-input:not([data-fluent-rtl-input]),',
        'textarea.query-box-textarea:not([data-fluent-rtl-input]),',
        'textarea.cdk-textarea-autosize:not([data-fluent-rtl-input]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        'textarea.query-box-input[data-fluent-rtl-input="rtl"],',
        'textarea.query-box-textarea[data-fluent-rtl-input="rtl"],',
        'textarea.cdk-textarea-autosize[data-fluent-rtl-input="rtl"] {',
        '  direction: rtl !important;',
        '  text-align: right !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '/* NotebookLM: محتوى الإجابات */',
        'div.message-text-content p:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        'div.message-text-content li:not([data-fluent-rtl-dir]):not([dir="rtl"]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        'div.message-text-content pre, div.message-text-content code {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '}'
      ].join('\n')
    },

    'web.whatsapp.com': {
      id: 'whatsapp',
      selectors: ['web.whatsapp.com'],
      targetSelectors: [
        { selector: 'span.selectable-text', applyTextAlign: true }
      ],
      css: ''
    },

    'www.perplexity.ai': {
      id: 'perplexity',
      streaming: true,
      selectors: ['www.perplexity.ai', 'perplexity.ai'],
      targetSelectors: [
        { selector: '[class*="prose"] p', applyTextAlign: true },
        { selector: '[class*="prose"] li', applyTextAlign: true }
      ],
      css: [
        '/* Perplexity: فقرات الردود الحية */',
        '[class*="prose"] p:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '[class*="prose"] li:not([data-fluent-rtl-dir]):not([dir="rtl"]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* Perplexity: محرر الإدخال */',
        '#ask-input:not([data-fluent-rtl-input]),',
        '.composer-editable[data-lexical-editor="true"]:not([data-fluent-rtl-input]),',
        '[data-lexical-editor="true"][contenteditable="true"]:not([data-fluent-rtl-input]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '#ask-input[data-fluent-rtl-input="rtl"],',
        '.composer-editable[data-lexical-editor="true"][data-fluent-rtl-input="rtl"],',
        '[data-lexical-editor="true"][contenteditable="true"][data-fluent-rtl-input="rtl"] {',
        '  direction: rtl !important;',
        '  text-align: right !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '/* Perplexity: كل كتل الكود (بما فيها رسائل المستخدم) تبقى LTR */',
        'main pre, main pre code,',
        'div.prose pre, [class*="prose"] pre, pre[class*="not-prose"] {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '  text-align: left !important;',
        '}',
        'div.prose code:not(pre code), [class*="prose"] code:not(pre code) {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '/* Perplexity: تجاوز text-left داخل الجداول العربية وتصحيح الشريط الجانبي */',
        'table[data-fluent-rtl-dir="rtl"] th.text-left,',
        'table[data-fluent-rtl-dir="rtl"] td.text-left {',
        '  text-align: start !important;',
        '}',
        'aside a, nav a {',
        '  unicode-bidi: plaintext !important;',
        '}'
      ].join('\n')
    },

    // #28: قروك
    'grok.com': {
      id: 'grok',
      streaming: true,
      loadDelay: 1200,
      selectors: ['grok.com', 'grok.x.ai'],
      targetSelectors: [
        { selector: '.response-content-markdown p', applyTextAlign: true },
        { selector: '.response-content-markdown li', applyTextAlign: true },
        { selector: '.message-bubble p', applyTextAlign: true },
        { selector: '.message-bubble li', applyTextAlign: true }
      ],
      css: [
        '/* Grok: صندوق الإدخال — محددات بنيوية لا تعتمد على لغة الواجهة */',
        '.query-bar [contenteditable="true"]:not([data-fluent-rtl-input]),',
        '.query-bar textarea:not([data-fluent-rtl-input]),',
        '[data-testid="chat-input"] [contenteditable="true"]:not([data-fluent-rtl-input]),',
        '[data-composer-surface="true"] [contenteditable="true"]:not([data-fluent-rtl-input]),',
        '.query-bar-editor:not([data-fluent-rtl-input]),',
        'textarea[aria-label*="Ask Grok"]:not([data-fluent-rtl-input]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '.query-bar [contenteditable="true"][data-fluent-rtl-input="rtl"],',
        '.query-bar textarea[data-fluent-rtl-input="rtl"],',
        '[data-testid="chat-input"] [contenteditable="true"][data-fluent-rtl-input="rtl"],',
        '[data-composer-surface="true"] [contenteditable="true"][data-fluent-rtl-input="rtl"],',
        '.query-bar-editor[data-fluent-rtl-input="rtl"],',
        'textarea[aria-label*="Ask Grok"][data-fluent-rtl-input="rtl"] {',
        '  direction: rtl !important;',
        '  text-align: right !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '[data-testid="chat-input"] > div[dir="ltr"]:has([data-fluent-rtl-input="rtl"]) {',
        '  direction: rtl !important;',
        '}',
        '/* Grok: فقاعات الرسائل وردود النموذج */',
        '.message-bubble:not([data-fluent-rtl-dir]):not([dir="rtl"]), .response-content-markdown:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '.message-bubble p:not([data-fluent-rtl-dir]):not([dir="rtl"]), .message-bubble li:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '.response-content-markdown p:not([data-fluent-rtl-dir]):not([dir="rtl"]), .response-content-markdown li:not([data-fluent-rtl-dir]):not([dir="rtl"]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* Grok: عدم تقطيع كلمات البث [data-sd-animate] كجزر معزولة */',
        '[data-fluent-rtl-dir="rtl"] span[data-sd-animate] {',
        '  unicode-bidi: normal !important;',
        '  direction: inherit !important;',
        '}',
        '/* Grok: الجداول العربية تتغلب على dir="auto" للخلايا */',
        'table[data-fluent-rtl-dir="rtl"] th[dir="auto"],',
        'table[data-fluent-rtl-dir="rtl"] td[dir="auto"] {',
        '  direction: rtl !important;',
        '  text-align: start !important;',
        '}',
        '/* Grok: الكود يبقى LTR دائماً */',
        '.message-bubble pre, .message-bubble code,',
        '.response-content-markdown pre, .response-content-markdown code {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '  text-align: left !important;',
        '}',
        '/* Grok: الاقتباس على جهة البداية المنطقية */',
        '.message-bubble blockquote, .response-content-markdown blockquote {',
        '  border-inline-start: 4px solid currentColor !important;',
        '  border-inline-end: none !important;',
        '  padding-inline-start: 1em !important;',
        '  padding-inline-end: 0 !important;',
        '}',
        '/* Grok: القوائم */',
        '.message-bubble ul, .message-bubble ol,',
        '.response-content-markdown ul, .response-content-markdown ol {',
        '  padding-inline-start: 1.5em !important;',
        '  padding-inline-end: 0 !important;',
        '}'
      ].join('\n')
    },

    // #28: Google AI Studio — نفس أسلوب CSS-only
    'aistudio.google.com': {
      id: 'aistudio',
      streaming: true,
      loadDelay: 2000,
      selectors: ['aistudio.google.com', 'makersuite.google.com'],
      targetSelectors: [],
      css: [
        '/* AI Studio: صندوق الإدخال وتعليمات النظام */',
        'ms-prompt-input-wrapper textarea:not([data-fluent-rtl-input]),',
        'ms-autosize-textarea textarea:not([data-fluent-rtl-input]),',
        'textarea[aria-label="Type something"]:not([data-fluent-rtl-input]),',
        'ms-system-instructions textarea:not([data-fluent-rtl-input]),',
        '/* #42: محددات مؤكدة من البنية الحية — ms-prompt-box + سمات Angular ثابتة */',
        'ms-prompt-box textarea:not([data-fluent-rtl-input]),',
        '.prompt-box-container textarea:not([data-fluent-rtl-input]),',
        '.textarea-row textarea:not([data-fluent-rtl-input]),',
        'textarea[formcontrolname="promptText"]:not([data-fluent-rtl-input]),',
        'textarea[cdktextareaautosize]:not([data-fluent-rtl-input]),',
        'main textarea[placeholder*="prompt" i]:not([data-fluent-rtl-input]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* AI Studio: صندوق الإدخال عند كشف العربية */',
        'ms-prompt-box textarea[data-fluent-rtl-input="rtl"],',
        '.prompt-box-container textarea[data-fluent-rtl-input="rtl"],',
        '.textarea-row textarea[data-fluent-rtl-input="rtl"],',
        'main textarea[data-fluent-rtl-input="rtl"] {',
        '  direction: rtl !important;',
        '  text-align: right !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '/* AI Studio: عرض النص داخل صندوق الإدخال */',
        'ms-prompt-box .text-wrapper,',
        '.prompt-box-container .text-wrapper,',
        '.textarea-row .text-wrapper {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* AI Studio: الرسائل (مع استثناء التفكير) — العناصر الموسومة تفوز بالغالبية */',
        'ms-chat-turn:not(:has(ms-thought-chunk)) .chat-turn-container,',
        'div.user-prompt-container, div.text-wrapper,',
        'ms-cmark-node p:not([data-fluent-rtl-dir]), ms-cmark-node li:not([data-fluent-rtl-dir]),',
        'ms-cmark-node blockquote:not([data-fluent-rtl-dir]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* #38/#43: شبكة أمان عامة — تعمل مع أي بنية مستقبلية، والوسوم تفوز */',
        'main p:not([data-fluent-rtl-dir]), main li:not([data-fluent-rtl-dir]),',
        'main blockquote:not([data-fluent-rtl-dir]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        'main ul, main ol {',
        '  padding-inline-start: 1.5em !important;',
        '  padding-inline-end: 0 !important;',
        '}',
        'main blockquote {',
        '  border-inline-start: 4px solid currentColor !important;',
        '  border-inline-end: none !important;',
        '  padding-inline-start: 1em !important;',
        '  padding-inline-end: 0 !important;',
        '}',
        '/* AI Studio: الكود يبقى LTR */',
        'ms-code-block, ms-code-block pre, ms-code-block code,',
        'main pre, main code {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '  text-align: left !important;',
        '}'
      ].join('\n')
    },

    // #5: مفاتيح YouTube/Twitter/Facebook/Google تُعبّر عن معرف الـ profile
    // البحث الفعلي يتم عبر حقل selectors أدناه → يشمل كل sub-domains

    'youtube': {
      id: 'youtube',
      selectors: ['www.youtube.com', 'youtube.com', 'm.youtube.com'],
      targetSelectors: [],
      css: [
        '/* YouTube: حماية شريط البحث واقتراحات الإكمال التلقائي */',
        'yt-searchbox,',
        '.ytSearchboxComponentHost,',
        'ytd-searchbox,',
        'ytd-searchbox[role="search"],',
        '#search-form,',
        '#search,',
        'ytd-masthead #search,',
        '[class*="searchbox"]:not(.ytSearchboxComponentSuggestionsContainer):not([class*="Suggestion"]) {',
        '  unicode-bidi: isolate !important;',
        '}',
        'input.ytSearchboxComponentInput:not([data-fluent-rtl-input]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '',
        '/* YouTube: إصلاح قائمة اقتراحات البحث ومنع انقلاب النصوص المقتطعة */',
        '.gstl_50,',
        '.sbdd_a,',
        '.sbdd_b,',
        '.sbsb_a,',
        '.sbsb_b,',
        '.sbsb_c,',
        '.sbqs_c,',
        '#suggestions,',
        '.ytSearchboxComponentSuggestionsContainer,',
        '.ytSearchboxComponentSuggestion {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '',
        '/* YouTube: إلغاء العزل عن الأبناء النصية للاقتراح ليبقى النص سياقاً واحداً */',
        '.sbqs_c *,',
        '.ytSearchboxComponentSuggestion *,',
        '[class*="sbqs_"] *,',
        '[class*="sbsb_"] * {',
        '  unicode-bidi: normal !important;',
        '  direction: inherit !important;',
        '}',
        '',
        '/* YouTube: إصلاح عناوين الفيديو */',
        'ytd-video-primary-info-renderer h1,',
        'ytd-watch-metadata h1 {',
        '  text-align: start !important;',
        '}',
        '',
        '/* YouTube: إصلاح الوصف */',
        '#description-inner,',
        'ytd-expandable-video-description-body-renderer {',
        '  text-align: start !important;',
        '}',
        '',
        '/* YouTube: إصلاح التعليقات */',
        'ytd-comment-renderer #content-text {',
        '  text-align: start !important;',
        '}',
        '',
        '/* YouTube: حماية الـ header و sidebar */',
        'ytd-masthead,',
        'ytd-guide-section-renderer,',
        'ytd-mini-guide-renderer {',
        '  unicode-bidi: isolate;',
        '}',
        '',
        '/* YouTube: حماية أزرار التحكم */',
        'ytd-menu-renderer,',
        'ytd-button-renderer,',
        'ytd-toggle-button-renderer {',
        '  unicode-bidi: isolate;',
        '}',
        '',
        '/* YouTube: حماية شريط الـ chips */',
        'ytd-chip-cloud-renderer {',
        '  unicode-bidi: isolate;',
        '}'
      ].join('\n')
    },

    'twitter': {
      id: 'twitter',
      // #5: يشمل x.com وtwitter.com ومتغيراتهما عبر selectors
      selectors: ['twitter.com', 'x.com', 'mobile.twitter.com', 'www.x.com'],
      targetSelectors: [
        { selector: '[data-testid="tweetText"]', applyTextAlign: true }
      ],
      css: [
        '/* Twitter/X: أسماء المستخدمين */',
        '[data-testid="User-Name"] span {',
        '  unicode-bidi: isolate !important;',
        '}'
      ].join('\n')
    },

    'facebook': {
      id: 'facebook',
      selectors: ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com'],
      targetSelectors: [],
      css: [
        '/* Facebook: المنشورات */',
        '[data-ad-preview="message"] span {',
        '  unicode-bidi: isolate;',
        '}'
      ].join('\n')
    },

    'google': {
      id: 'google',
      selectors: ['google.com', 'www.google.com'],
      targetSelectors: [],
      css: [
        '/* Google: نتائج البحث */',
        '.g .VwiC3b,',
        '.g .st {',
        '  text-align: start !important;',
        '}',
        '/* Google: ترجمة */',
        '.ryNqvb {',
        '  text-align: start !important;',
        '}'
      ].join('\n')
    },

    'mail.google.com': {
      id: 'gmail',
      selectors: ['mail.google.com'],
      targetSelectors: [],
      css: [
        '/* Gmail: محتوى البريد */',
        '.ii .a3s {',
        '  text-align: start !important;',
        '}'
      ].join('\n')
    },

    'reddit': {
      id: 'reddit',
      selectors: ['reddit.com', 'www.reddit.com', 'old.reddit.com'],
      targetSelectors: [],
      css: [
        '/* Reddit: المنشورات */',
        '[data-testid="post-container"] [slot="text-body"],',
        '.md-text {',
        '  text-align: start !important;',
        '}'
      ].join('\n')
    },

    'linkedin': {
      id: 'linkedin',
      selectors: ['linkedin.com', 'www.linkedin.com'],
      targetSelectors: [],
      css: [
        '/* LinkedIn: المنشورات */',
        '.feed-shared-text {',
        '  text-align: start !important;',
        '}'
      ].join('\n')
    },

    'github.com': {
      id: 'github',
      selectors: ['github.com', 'www.github.com'],
      targetSelectors: [],
      css: [
        '/* GitHub: حماية قائمة المستودعات الإنجليزية وبطاقاتها */',
        '#user-repositories-list, #user-repositories-list ul, .repo-list {',
        '  direction: ltr !important;',
        '  text-align: left !important;',
        '}',
        '#user-repositories-list p[itemprop="description"][data-fluent-rtl-dir="rtl"] {',
        '  direction: rtl !important;',
        '  text-align: start !important;',
        '}',
        '/* GitHub: README والتعليقات العربية فقط */',
        '.markdown-body [data-fluent-rtl-dir="rtl"],',
        '.markdown-body:has([data-fluent-rtl-dir="rtl"]) {',
        '  text-align: start !important;',
        '}',
        '/* GitHub: الكود يبقى LTR */',
        '.markdown-body pre,',
        '.markdown-body code {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '  text-align: left !important;',
        '}',
        '/* GitHub: القوائم في وضع RTL */',
        '.markdown-body ul[data-fluent-rtl-dir="rtl"],',
        '.markdown-body ol[data-fluent-rtl-dir="rtl"] {',
        '  padding-right: 2em !important;',
        '  padding-left: 0 !important;',
        '}'
      ].join('\n')
    },

    // #35: Microsoft Copilot — يدعم النطاق الجديد copilot.com والقديم
    'copilot.microsoft.com': {
      id: 'copilot',
      streaming: true,
      loadDelay: 2000,
      selectors: ['copilot.com', 'www.copilot.com', 'copilot.microsoft.com', 'www.copilot.microsoft.com'],
      targetSelectors: [],
      css: [
        '/* Copilot: صندوق الإدخال */',
        'textarea#userInput, textarea[data-testid="composer-input"],',
        '[contenteditable="true"] {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* Copilot: فقاعات الرسائل */',
        '[data-content="user"], [data-content="assistant"],',
        '[data-testid="response-message"], [id$="-user-message"],',
        '.user-turn, .bot-turn {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* Copilot: الكود والرياضيات يبقيان LTR */',
        '[data-content="assistant"] pre, [data-content="assistant"] code,',
        '[data-testid="response-message"] pre, [data-testid="response-message"] code,',
        '.MathJax, .katex, math {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '  text-align: left !important;',
        '}',
        '/* Copilot: عناوين المحادثات في الشريط الجانبي */',
        'p.truncate[title] {',
        '  unicode-bidi: plaintext !important;',
        '}'
      ].join('\n')
    },

    // #35: Notion — محددات مؤكدة (data-block-id، notion-code-block)
    'notion.so': {
      id: 'notion',
      loadDelay: 2000,
      selectors: ['notion.so', 'www.notion.so', 'notion.com', 'www.notion.com'],
      targetSelectors: [],
      css: [
        '/* Notion: كتل المحتوى */',
        '.notion-page-content [data-block-id], [data-block-id] {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* Notion: ورقة النص القابلة للتحرير وعنوان الصفحة */',
        '[contenteditable="true"][data-content-editable-leaf="true"],',
        'div[role="textbox"][data-content-editable-leaf="true"][contenteditable="true"],',
        '[contenteditable="true"][placeholder="New page"] {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* Notion: العناوين */',
        '.notion-header-block, .notion-sub_header-block, .notion-sub_sub_header-block {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* Notion: ردود Notion AI */',
        '[data-ai-block="true"] {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* Notion: الكود يبقى LTR */',
        '.notion-code-block, .notion-code-block pre, .notion-code-block pre code {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '  text-align: left !important;',
        '}',
        '/* Notion: شجرة الصفحات في الشريط الجانبي */',
        '[role="treeitem"] {',
        '  unicode-bidi: plaintext !important;',
        '}'
      ].join('\n')
    },

    // #36: DeepSeek Harness — الواجهة نفسها على 127.0.0.1:3080
    '127.0.0.1': {
      id: 'dsh',
      streaming: true,
      loadDelay: 1500,
      requireSignatureSelector: '[data-chat-flow-kind], [data-composer-card], textarea[data-phase]',
      selectors: ['127.0.0.1', 'localhost'],
      targetSelectors: [],
      css: [
        '/* DSH: صندوق الإدخال — النص المرئي في [data-input-backdrop] لا في textarea */',
        'textarea[data-phase]:not([data-fluent-rtl-input]),',
        '[data-composer-card] [data-input-backdrop]:not([data-fluent-rtl-input]),',
        '[data-composer-card] [data-input-mirror]:not([data-fluent-rtl-input]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        'textarea[data-phase][data-fluent-rtl-input="rtl"],',
        '[data-composer-card] [data-input-backdrop][data-fluent-rtl-input="rtl"],',
        '[data-composer-card] [data-input-mirror][data-fluent-rtl-input="rtl"] {',
        '  direction: rtl !important;',
        '  text-align: right !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '/* DSH: فقاعات المستخدم والمساعد — الموسوم تفوز بالغالبية */',
        '[data-chat-flow-kind="user"], [data-chat-flow-kind="steering"],',
        '[data-chat-flow-kind="assistant-step"],',
        '[data-chat-flow-kind="assistant-step"] p:not([data-fluent-rtl-dir]),',
        '[data-chat-flow-kind="assistant-step"] li:not([data-fluent-rtl-dir]),',
        '[data-chat-flow-kind="user"] .gdEzaW_bubble:not([data-fluent-rtl-dir]),',
        '[data-variant="think"] {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* #41: فقاعة المستخدم — قاعدة عامة لا تعتمد على نوع الصف */',
        '.gdEzaW_bubble:not([data-fluent-rtl-dir]), .gdEzaW_userStack .gdEzaW_bubble:not([data-fluent-rtl-dir]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* DSH: الكود يبقى LTR (.md-code-block كلاس ثابت) */',
        '.md-code-block, .md-code-block pre, .md-code-block pre code,',
        '[data-chat-flow-kind="assistant-step"] pre,',
        '[data-chat-flow-kind="assistant-step"] code {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '  text-align: left !important;',
        '}',
        '/* DSH: الاقتباسات والقوائم */',
        '[data-conversation-scroll] blockquote,',
        '[data-chat-flow-kind="assistant-step"] blockquote {',
        '  border-inline-start: 4px solid currentColor !important;',
        '  border-inline-end: none !important;',
        '  padding-inline-start: 1em !important;',
        '  padding-inline-end: 0 !important;',
        '}',
        '[data-chat-flow-kind="assistant-step"] ul,',
        '[data-chat-flow-kind="assistant-step"] ol {',
        '  padding-inline-start: 1.5em !important;',
        '  padding-inline-end: 0 !important;',
        '}',
        '/* DSH: عناوين الجلسات في الشريط الجانبي */',
        '[role="treeitem"] {',
        '  unicode-bidi: plaintext !important;',
        '}'
      ].join('\n')
    },

    // #51: DeepSeek Web الرسمي — chat.deepseek.com
    'chat.deepseek.com': {
      id: 'deepseek',
      streaming: true,
      loadDelay: 1200,
      selectors: ['chat.deepseek.com'],
      targetSelectors: [],
      css: [
        '/* DeepSeek Web: صندوق الإدخال الافتراضي (دلالي + تقليدي) */',
        '#chat-input:not([data-fluent-rtl-input]),',
        'textarea#chat-input:not([data-fluent-rtl-input]),',
        '.ds-input textarea:not([data-fluent-rtl-input]),',
        'main textarea:not([data-fluent-rtl-input]),',
        'textarea[placeholder*="DeepSeek" i]:not([data-fluent-rtl-input]),',
        '[contenteditable="true"]:not([data-fluent-rtl-input]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* DeepSeek Web: صندوق الإدخال عند كشف العربية */',
        '#chat-input[data-fluent-rtl-input="rtl"],',
        'textarea#chat-input[data-fluent-rtl-input="rtl"],',
        '.ds-input textarea[data-fluent-rtl-input="rtl"],',
        'textarea[data-fluent-rtl-input="rtl"],',
        '[contenteditable="true"][data-fluent-rtl-input="rtl"] {',
        '  direction: rtl !important;',
        '  text-align: right !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '/* DeepSeek Web: فقاعات الرسائل وردود النموذج */',
        '.ds-markdown, .fbb737a4, [class*="message-content"], [class*="ds-message"],',
        '.ds-markdown p:not([data-fluent-rtl-dir]):not([dir="rtl"]), .ds-markdown li:not([data-fluent-rtl-dir]):not([dir="rtl"]),',
        '[class*="ds-message"] p:not([data-fluent-rtl-dir]):not([dir="rtl"]), [class*="ds-message"] li:not([data-fluent-rtl-dir]):not([dir="rtl"]) {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* DeepSeek Web: الجداول والأكواد المضمّنة */',
        '.ds-markdown table[data-fluent-rtl-dir="rtl"] th,',
        '.ds-markdown table[data-fluent-rtl-dir="rtl"] td {',
        '  text-align: start !important;',
        '}',
        '.ds-markdown p code, .ds-markdown li code {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '}',
        '/* DeepSeek Web: الكود والرياضيات يبقيان LTR */',
        '.ds-markdown pre, .ds-markdown pre code, .md-code-block,',
        '.ds-markdown .katex, .ds-markdown .katex-display {',
        '  direction: ltr !important;',
        '  unicode-bidi: isolate !important;',
        '  text-align: left !important;',
        '}',
        '/* DeepSeek Web: الشريط الجانبي لعناوين المحادثات المختلطة */',
        'nav a, nav a > div, a._546d736, a._546d736 > div,',
        '[class*="sidebar"] a, [class*="sidebar"] a > div {',
        '  unicode-bidi: plaintext !important;',
        '  text-align: start !important;',
        '}',
        '/* DeepSeek Web: الاقتباسات والقوائم */',
        '.ds-markdown blockquote {',
        '  border-inline-start: 4px solid currentColor !important;',
        '  border-inline-end: none !important;',
        '  padding-inline-start: 1em !important;',
        '  padding-inline-end: 0 !important;',
        '}',
        '.ds-markdown ul, .ds-markdown ol {',
        '  padding-inline-start: 1.5em !important;',
        '  padding-inline-end: 0 !important;',
        '}'
      ].join('\n')
    }
  };

  /**
   * الحصول على ملف الموقع بناءً على hostname
   * @param {string} hostname
   * @returns {Object|null}
   */
  function getProfile(hostname) {
    if (!hostname) return null;

    for (var key in PROFILES) {
      var profile = PROFILES[key];
      // فحص المفتاح المباشر أولاً
      if (hostname === key) return profile;
      // فحص قائمة selectors
      if (profile.selectors) {
        for (var i = 0; i < profile.selectors.length; i++) {
          var selector = profile.selectors[i];
          if (hostname === selector || hostname.endsWith('.' + selector)) {
            return profile;
          }
        }
      }
    }

    return null;
  }

  /**
   * تطبيق إصلاحات الموقع (دون هدم متكرر إذا كان نفس الـ profile سليماً)
   * @param {Object} profile
   */
  function applyProfile(profile) {
    if (!profile) return;

    var sameProfileActive = (activeProfileId === profile.id) &&
      (!_lastProfileCss || (profileStyleEl && profileStyleEl.isConnected));
    if (sameProfileActive) {
      ensureProfileStyleAlive();
      applyTargetSelectors(profile);
      return;
    }

    removeProfile();

    // 1. حقن CSS
    if (profile.css && profile.css.trim()) {
      _lastProfileCss = profile.css;
      profileStyleEl = document.createElement('style');
      profileStyleEl.id = 'fluent-rtl-site-profile';
      profileStyleEl.setAttribute('data-profile', profile.id);
      profileStyleEl.textContent = profile.css;
      document.head.appendChild(profileStyleEl);
    } else {
      _lastProfileCss = '';
    }

    activeProfileId = profile.id;

    // 2. تطبيق target selectors (مع تأخير إذا لزم)
    var delay = profile.loadDelay || 0;

    if (delay > 0) {
      profileTimer = setTimeout(function () {
        applyTargetSelectors(profile);
      }, delay);
    } else {
      applyTargetSelectors(profile);
    }

    // 3. مراقبة DOM للتطبيق الديناميكي
    if (profile.targetSelectors && profile.targetSelectors.length > 0) {
      profileObserver = new MutationObserver(function (mutations) {
        if (!activeProfileId) return;
        for (var i = 0; i < mutations.length; i++) {
          for (var j = 0; j < mutations[i].addedNodes.length; j++) {
            var node = mutations[i].addedNodes[j];
            if (node.nodeType === Node.ELEMENT_NODE) {
              applySelectorsToElement(node, profile);
            }
          }
        }
      });

      profileObserver.observe(document.body, {
        childList: true,
        subtree: true
      });
    }
  }

  function refreshTargetSelectors(profile) {
    if (!profile) return;
    ensureProfileStyleAlive();
    applyTargetSelectors(profile);
  }

  /**
   * تطبيق target selectors على الصفحة
   * @param {Object} profile
   */
  function applyTargetSelectors(profile) {
    if (!profile.targetSelectors) return;

    for (var i = 0; i < profile.targetSelectors.length; i++) {
      var config = profile.targetSelectors[i];
      if (config.enabled === false) continue;

      try {
        var elements = document.querySelectorAll(config.selector);
        for (var j = 0; j < elements.length; j++) {
          applyDirectionToElement(elements[j], config);
        }
      } catch (e) {
        // selector غير صالح — تجاهل
      }
    }
  }

  /**
   * تطبيق selector config على عنصر جديد
   * @param {Element} node
   * @param {Object} profile
   */
  function applySelectorsToElement(node, profile) {
    for (var i = 0; i < profile.targetSelectors.length; i++) {
      var config = profile.targetSelectors[i];
      if (config.enabled === false) continue;

      try {
        if (node.matches && node.matches(config.selector)) {
          applyDirectionToElement(node, config);
        }
        var children = node.querySelectorAll(config.selector);
        for (var j = 0; j < children.length; j++) {
          applyDirectionToElement(children[j], config);
        }
      } catch (e) {
        // تجاهل
      }
    }
  }

  /**
   * #7: فحص آمن للـ display/transform بكاش لتقليل استدعاءات getComputedStyle
   * @param {Element} el
   * @returns {boolean} true = آمن للتطبيق
   */
  function _isSafeForProfile(el) {
    var cached = _displayCache.get(el);
    if (cached !== undefined) return cached;

    try {
      var style = getComputedStyle(el);
      var display = style.display;
      if (display === 'flex' || display === 'inline-flex' ||
          display === 'grid' || display === 'inline-grid') {
        _displayCache.set(el, false);
        return false;
      }
      var transform = style.transform;
      if (transform && transform !== 'none') {
        _displayCache.set(el, false);
        return false;
      }
      _displayCache.set(el, true);
      return true;
    } catch (e) {
      _displayCache.set(el, false);
      return false;
    }
  }

  /**
   * تطبيق direction على عنصر محدد
   * @param {Element} el
   * @param {Object} config
   */
  function applyDirectionToElement(el, config) {
    if (!el || el.hasAttribute('data-fluent-profile-applied')) return;

    // #7: استخدام الكاش بدل استدعاء getComputedStyle مباشرة
    if (!_isSafeForProfile(el)) return;

    // لا نطبق إذا كان bidi-fix قد عالجه بالفعل
    if (el.hasAttribute('data-fluent-rtl-dir')) return;

    // لا نفرض RTL على عنصر غير عربي إلا إذا نصّ الملف صراحة على forceRTL
    if (!config.forceRTL) {
      var det = window.FluentRTL && window.FluentRTL.detector;
      var txt = (el.textContent || '').trim();
      if (det && det.hasArabicContent && (!txt || !det.hasArabicContent(txt))) {
        return;
      }
    }

    // حفظ القيم الأصلية
    var originalDir = el.getAttribute('dir') || '';
    var originalTextAlign = el.style.textAlign || '';
    el.setAttribute('data-fluent-profile-original-dir', originalDir);
    el.setAttribute('data-fluent-profile-original-text-align', originalTextAlign);
    el.setAttribute('data-fluent-profile-applied', config.forceRTL ? 'force' : 'auto');

    // تطبيق direction
    el.setAttribute('dir', 'rtl');

    // تطبيق text-align
    if (config.applyTextAlign) {
      el.style.setProperty('text-align', 'start', 'important');
    }

    appliedElements.push(el);
  }

  /**
   * #39: إعادة حقن CSS الـ profile إذا حذفه التطبيق (بعض SPAs تنظف head)
   */
  function ensureProfileStyleAlive() {
    if (!activeProfileId || !_lastProfileCss) return;
    if (profileStyleEl && profileStyleEl.isConnected) return;

    profileStyleEl = document.createElement('style');
    profileStyleEl.id = 'fluent-rtl-site-profile';
    profileStyleEl.setAttribute('data-profile', activeProfileId);
    profileStyleEl.textContent = _lastProfileCss;
    document.head.appendChild(profileStyleEl);
  }

  /**
   * إزالة إصلاحات الموقع
   */
  function removeProfile() {
    // إزالة CSS
    if (profileStyleEl && profileStyleEl.parentNode) {
      profileStyleEl.parentNode.removeChild(profileStyleEl);
    }
    profileStyleEl = null;

    // إزالة timer
    if (profileTimer) {
      clearTimeout(profileTimer);
      profileTimer = null;
    }

    // إزالة observer
    if (profileObserver) {
      profileObserver.disconnect();
      profileObserver = null;
    }

    // #7: تصفية كاش الـ display عند إزالة الـ profile
    _displayCache = new WeakMap();

    // إزالة التغييرات من العناصر
    for (var i = 0; i < appliedElements.length; i++) {
      var el = appliedElements[i];
      if (!el || !el.parentNode) continue;

      var originalDir = el.getAttribute('data-fluent-profile-original-dir');
      var originalTextAlign = el.getAttribute('data-fluent-profile-original-text-align');

      // لا نستعيد إذا كان bidi-fix قد عالجه بعد ذلك
      if (el.hasAttribute('data-fluent-rtl-dir')) continue;

      if (originalDir) {
        el.setAttribute('dir', originalDir);
      } else {
        el.removeAttribute('dir');
      }

      if (originalTextAlign) {
        el.style.textAlign = originalTextAlign;
      } else {
        el.style.removeProperty('text-align');
      }

      el.removeAttribute('data-fluent-profile-applied');
      el.removeAttribute('data-fluent-profile-original-dir');
      el.removeAttribute('data-fluent-profile-original-text-align');
    }

    appliedElements = [];
    activeProfileId = null;
  }

  /**
   * الحصول على كل الملفات
   * @returns {Object}
   */
  function getAllProfiles() {
    return PROFILES;
  }

  // تصدير
  window.FluentRTL.siteProfiles = {
    getProfile: getProfile,
    applyProfile: applyProfile,
    removeProfile: removeProfile,
    ensureProfileStyleAlive: ensureProfileStyleAlive,
    refreshTargetSelectors: refreshTargetSelectors,
    getAllProfiles: getAllProfiles
  };
})();
