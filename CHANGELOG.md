# سجل التغييرات

ملاحظات الإصدارات المنشورة: https://github.com/SMSMy/Fluent-Arabic-Web/releases

## Fluent Arabic Web — الإصدار v4.4.0

### 🔧 الإصلاحات الرئيسية والتحسينات
- **إيقاف الارتجاف وإعادة الحقن المتكررة (P0):** إصلاح شرط `selfHealInjectedStyles` وإزالة هدم نمط الموقع في `siteProfiles.applyProfile` وتثبيت منطق التراجع عن الترجمة (Google & Edge Translator) وإضافة **كاسر الدائرة (Loop Breaker)**، مع حماية التبويبات الخلفية من تجمّد `fluent-rtl-freeze`.
- **حماية أيقونات Google / Material Symbols:** إزالة فرض `font-family: ... monospace !important` من `protection.css` وحماية `.google-symbols` و`.luminous-icon` و`mat-icon` (حل تكسّر أيقونات NotebookLM وAI Studio وتحولها لنصوص متداخلة).
- **سلامة الأقواس وعلامات الترقيم والـ BiDi:** منع عزل `span` المفردة داخل الكتل النصية، والترقية من `unicode-bidi: embed` إلى `isolate`، ومنع بقاء `plaintext` على الفقرات العربية/`dir="rtl"` (حل كسر `(Logical Properties)` في Gemini وتقطيع كلمات البث في Grok).
- **إصلاح القوائم والجداول وحماية قوائم البطاقات:** اشتراط الأغلبية العربية ومنع قلب قوائم البطاقات مثل `#user-repositories-list ul` في GitHub، مع دعم قوائم `display: flex` العمودية (ChatGPT) وجداول RTL وتجاوز `th.text-left` (Perplexity).
- **تحديث ملفات المواقع وإزالة Discord:** تحديث محددات ChatGPT وGrok وDeepSeek Web وGemini وPerplexity وYouTube (`yt-searchbox`) وCopilot (`copilot.com`) وNotebookLM (`notebook.google.com`) وNotion (`notion.com`) وإزالة Discord بالكامل.
- **التخزين والـ Popup وتقليص الحزمة:** نقل `perSite` إلى `chrome.storage.local`، وحالة التبويب إلى `chrome.storage.session`، وتعزيز «طبيب الموقع» بعداد التعارضات وحالة الترجمة وزر إعادة التطبيق، وحذف نداء `fonts.googleapis.com`، واستبدال خط أيقونات الـ Popup بـ SVG مضمّن مع استبعاد `.otf` غير المستخدمة لتقليص الحزمة.
- **جودة الكود والتحقق:** نجاح 110 اختبارات آلية بنسبة 100% عبر `npm test`، مع تحقق متصفح فعلي في Headless Chromium.

### 📦 ملف الحزمة المرفق (Store Package)
- **الملف:** `fluent-arabic-web-4.4.0.zip` (`2.95 MB` — جاهز للرفع المباشر إلى سوق كروم الإلكتروني Chrome Web Store بدون خطوط `.otf` غير مستخدمة أو خط `MaterialSymbolsOutlined`).

---

## Fluent Arabic Web — الإصدار v4.3.0

### 🚀 الجديد في هذا الإصدار (What's New)

#### 1. ذكاء اصطناعي ومربعات إدخال وردود أكثر دقة (AI & BiDi Precision)
- **دعم النصوص الهجينة التي تبدأ بكلمات إنجليزية:** تصحيح اتجاه الجمل العربية التي تبدأ بمصطلحات تقنية أو أرقام أو رموز (مثل `System Partitions في معلومات النظام...` أو `DeepFilterNet3 (~2M) خفيف...`) في كل من صناديق الإدخال (Query Bars) وفقاعات ردود النماذج ومحررات النصوص المتطورة (ProseMirror / Tiptap / ContentEditable).
- **إصلاح قوائم Grok النقطية بالكامل:** حل مشكلة انقلاب القوائم النقطية في Grok ومحاذاتها لليمين بثبات، وإصلاح تعارض كلاسات Tailwind (`whitespace-pre-wrap` و `whitespace-normal`) مع استثناءات محررات الأكواد.
- **ملف تعريف DeepSeek Web:** إضافة ملف تعريف مخصص لـ `chat.deepseek.com` لضبط اتجاه صناديق المحادثة والردود تلقائياً.
- **حماية الأقواس والأرقام:** عزل الحروف اللاتينية والرموز الرياضية (`unicode-bidi: isolate`) لمنع تسربها أو انعكاسها في سياق الردود العربية.

#### 2. التوافق الفوري مع أدوات الترجمة (Google & Edge Translator Detection)
- **تفعيل تلقائي عند الترجمة:** تفعيل اتجاه RTL فوراً وتلقائياً على مستودعات GitHub والصفحات أحادية الصفحة (SPA) بمجرد ترجمتها إلى العربية دون الحاجة إلى إعادة تشغيل الإضافة يدوياً.
- **إتاحة الأنماط الآمنة:** إدراج ملفات الأنماط في `web_accessible_resources` لضمان تحميلها التام والسلس دون اعتراض سياسات أمان المتصفح.

#### 3. استقرار النظام والأداء (Stability & Hardening)
- **تحصين رسائل المتصفح:** فحص `chrome.runtime.lastError` والمنافذ غير المتزامنة لمنع ظهور شارة الخطأ الحمراء في المتصفح.
- **إدارة الإعدادات:** دعم استيراد وتصدير المحددات المخصصة ومحددات المواقع من واجهة الـ Popup.
- **جودة الكود:** نجاح 79 اختباراً آلياً بنسبة 100%.

---

### 📦 ملف الحزمة المرفق (Store Package)
- **الملف:** `fluent-arabic-web-4.3.0.zip` (مرفق في هذا الريليز وجاهز للرفع المباشر إلى سوق كروم الإلكتروني Chrome Web Store).
