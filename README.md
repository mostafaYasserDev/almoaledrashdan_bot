# 🤖 بوت تليجرام الشخصي الذكي (`OpenCode × Telegram`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Bun](https://img.shields.io/badge/Runtime-Bun-f9f1e1?logo=bun)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![GitHub stars](https://img.shields.io/github/stars/mostafaYasserDev/almoaledrashdan_bot?style=social)](https://github.com/mostafaYasserDev/almoaledrashdan_bot)

بوت تليجرام متكامل مبني بـ **Bun + TypeScript + grammY + SQLite** يأخذ **اسم وشخصية البوت الذي تنشئه بنفسك** في `@BotFather`، ويجمع بين **4 أنظمة معزولة وآمنة** في بوت واحد:
1. **مساعد شخصي ذكي على جهازك** عبر خادم **OpenCode** المحلي.
2. **لوحة تحكم موحدة (`/menu`)** تدير كل المزايا بالأزرار دون زحمة أوامر.
3. **بوابة تواصل احترافية مع الزوار (`Contact Relay`)** بعزل أمني تام عن جهازك.
4. **إدارة الجروبات والقنوات** (حماية، أقفال، CAPTCHA، ذكاء معزول، وجدولة منشورات).

---

## ✨ ماذا يفعل البوت؟

### 1. المساعد الشخصي (للمالك فقط في الشات الخاص)
- **تنفيذ المهام على الجهاز عبر OpenCode**: إرسال نصوص، فويسات، صور، ملفات، أو ألبومات كاملة مع بث حي مريح للعين (النص ثابت في الأعلى وشريط الحالة في الأسفل)، **تشغيل تلقائي لخدمة OpenCode بعد إعادة تشغيل الجهاز**، وتوليد **عناوين ذكية تلقائية** للمحادثات في `/sessions`.
- **تبديل تلقائي للموديلات (Fallback)**: عند حدوث Rate Limit على موديل، ينتقل تلقائياً للموديل التالي ويوقف الموديل المشغول مؤقتاً.
- **الصوتيات الذكية (في تليجرام)**:
  - تفريغ الرسائل الصوتية بدقة عالية **لكل اللهجات العربية والفصحى** عبر معالجة الصوت (`ffmpeg` 16kHz Mono) ثم **Groq `whisper-large-v3`** (أو `whisper.cpp` محلياً عبر `LOCAL_WHISPER_BIN`)، و3 أوضاع عرض من `/menu` (**مطوي** أعلى الرد افتراضياً، **صامت** بتفاعل `👍` فقط، أو **ظاهر**).
  - ريكوردات تليجرام (`OGG/Opus`) بصوت بشري طبيعي بالعربية **الفصحى** أو **المصرية** عبر **Gemini 2.5 Flash TTS** (اختياري بمفتاح `GEMINI_API_KEY` مجاني) أو **Microsoft Edge Neural TTS** (`@andresaya/edge-tts` مجاناً بدون أي مفتاح)، مع خيار `TTS_STYLE=fusha|egyptian` وبثلاثة أوضاع واضحة (**مغلق 🔇** افتراضياً، **عند الفويس فقط 🎙️**، أو **دائماً 🔊**).
- **التحديث بضغطة زر (`/update`)**: فحص التحديثات وسحبها من GitHub وإعادة تشغيل البوت تلقائياً من `/menu` أو `/update`.
- **إدارة الملفات والنظام**: متصفح ملفات تفاعلي (`/files`)، بحث سريع عن الملفات وإرسالها بضغطة زر (`/find`)، إرسال الصور والفيديوهات والملفات تلقائياً بنوعها الصحيح (`/get` أو بالطلب المباشر من الذكاء الاصطناعي)، أخذ لقطة شاشة فورية (`/screenshot`)، إدارة العمليات الثقيلة وإيقافها (`/ps`, `/kill`)، فتح الروابط والتطبيقات على الجهاز (`/open`)، حفظ المشاريع المفضلة (`/bookmark`)، مراقب صحة اللاب (`/sys`)، ملخص تعديلات Git (`/diff`)، وتصدير المحادثات (`/export`).
- **الإنتاجية والذاكرة**: تذكيرات عادية ومتكررة (`daily@09:00`, `every@2h`) مع أزرار تأجيل، مهام مجدولة تلقائية (`/automate`)، ذاكرة دائمة تُحقن في الجلسات الجديدة (`/remember`)، واختصارات مخصصة (`/shortcut`).

### 2. بوابة التواصل مع الناس (`Contact Relay`)
- **عزل أمني 100%**: الزوار لا يصلون أبداً إلى OpenCode أو ملفات الجهاز، وتُمنع عنهم أوامر الإدارة بلباقة.
- **تجربة سلسة للزائر**:
  - ترحيب واضح في `/start` يخيّر الزائر بين الإرسال المباشر للمالك أو الدردشة الآمنة مع البوت أولاً.
  - توضيح التوصيل الافتراضي الصامت في أول المحادثة بدون رسائل تأكيد متكررة ومزعجة.
  - تجميع الرسائل المتتالية خلال 4 ثوانٍ في إشعار واحد، وكشف السبام والنقاط المتكررة.
- **تحكم احترافي للمالك**:
  - **وضع المحادثة الحية (`💬 فتح محادثة`)**: استقبال وإرسال مباشر مع تثبيت تنبيه أعلى الشات + زر خروج دائم فوق الكيبورد + خروج تلقائي عند `/new` أو بعد 15 دقيقة خمول.
  - **سجل المحادثات في `/menu`**: قائمة زوار مرقمة بالصفحات وفلتر (`الكل` / `🔴 غير مقروء`)، مع عرض السجل الثلاثي (الزائر + البوت AI + المالك).
  - **ردود فعل بالإيموجي في الاتجاهين** (`❤` `👍` `😁` `🔥`) + **اقتراحات ردود بالذكاء الاصطناعي** مع أزرار مرقمة (`📤 1`, `📤 2`...).

### 3. إدارة الجروبات والقنوات
- **للجروبات**: التحقق عند الدخول (`CAPTCHA`)، منع الإغراق (`Anti-Flood`)، الأقفال (الروابط، `@`، التوجيه، الوسائط، الكلمات المحظورة)، حذف رسائل الدخول/الخروج، نظام التحذيرات (`/warn`)، أوامر الإشراف (`/ban`, `/kick`, `/mute`, `/purge`, `/rules`, `/setwelcome`, `/filter`, `/summary`)، وتفاعل البوت الذكي المعزول عند مناداته.
- **للقنوات**: نشر منشورات فورية أو مجدولة (`/chsched`) من الخاص.
- **إدارة خاصة لكل مشرف (`/manage`)**: أي مشرف في جروب أو قناة يرى ويدير فقط المجموعات/القنوات التي يملك صلاحية الإشراف فيها (بعد التحقق عبر `getChatMember`).

---

## 📋 الأوامر الأساسية في قائمة `/`
تم اختصار قائمة `/` لـ **6 أوامر فقط** لمنع التشتيت، وكل الباقي موجود داخل `/menu`:
- `/menu` — لوحة التحكم الشاملة
- `/new` — جلسة جديدة
- `/files` — متصفح الملفات
- `/abort` — إيقاف المهمة الحالية
- `/status` — الحالة العامة
- `/help` — المساعدة

*(تتوفر أيضاً أوامر نصية مثل `/manage`, `/find`, `/ps`, `/kill`, `/open`, `/screenshot`, `/sys`, `/diff`, `/export`, `/remind`, `/automate`, `/remember`, `/shortcut`, `/voice`, `/update`, `/restart`, `/exit`).*

---

## 🗂️ هيكل المشروع

```text
src/
├── config.ts              # قراءة .env والإعدادات وعزل بيئة الاختبار
├── deviceControl.ts       # البحث السريع وإدارة العمليات وفتح الروابط (Win/Mac/Linux)
├── format.ts              # تحويل Markdown إلى Telegram HTML وتقسيم الرسائل بأمان
├── mediaBridge.ts         # جسر إرسال الصور والفيديو والملفات ولقطات الشاشة من الجهاز لتليجرام
├── models.ts              # إدارة الموديلات والـ Fallback
├── oc.ts                  # عميل OpenCode REST + SSE
├── reminders.ts           # مجدول التذكيرات والمهام المتكررة
├── runtime.ts             # قفل التزامن، الطابور، وحقن الذاكرة
├── screenshot.ts          # التقاط لقطات الشاشة عبر Linux / macOS / Windows
├── state.ts               # قاعدة بيانات SQLite (WAL) لكل الجداول
├── system.ts              # تقارير صحة النظام و Git diff
├── tts.ts                 # توليد ريكوردات تليجرام بالعربية الفصحى والمصرية (OGG/Opus)
├── turn.ts                # إدارة البث الحي المريح للعين
├── updater.ts             # فحص وتنزيل التحديثات وإعادة تشغيل الخدمة (/update)
├── index.ts               # نقطة الدخول والتوجيه حسب نوع الشات
└── handlers/
    ├── channels.ts        # مجدول منشورات القنوات
    ├── commands.ts        # الأوامر الأساسية وشاشات الإدارة
    ├── contact.ts         # بوابة التواصل مع الزوار والمحادثة الحية
    ├── events.ts          # معالجة أحداث OpenCode SSE
    ├── files.ts           # متصفح الملفات والمفضلة
    ├── groupMenu.ts       # لوحة إدارة الجروبات والقنوات في الخاص
    ├── groups.ts          # محرك حماية وإدارة الجروبات
    ├── media.ts           # الصوتيات والألبومات والملفات
    └── menu.ts            # لوحة /menu الرئيسية
tests/                     # اختبارات الوحدة (bun test)
```

---

## 🚀 التثبيت والتشغيل بأمر واحد (Windows • macOS • Linux)

المثبّت التلقائي ينزّل المشروع، ويثبّت `Bun` و`OpenCode` والمكتبات تلقائياً، ويفتح لك واجهة ويب محلية لإدخال التوكن والـ ID، ثم يفعّل التشغيل التلقائي عند إقلاع الجهاز:

### 🐧 Linux & 🍎 macOS (أمر واحد في Terminal):
```bash
curl -fsSL https://raw.githubusercontent.com/mostafaYasserDev/almoaledrashdan_bot/main/setup.sh | bash
```
*(أو بعد تنزيل الريبو: شغّل `./setup.sh` أو انقر نقراً مزدوجاً على `install.command` على macOS).*

### 🪟 Windows (أمر واحد في PowerShell أو انقر `install.bat`):
```powershell
irm https://raw.githubusercontent.com/mostafaYasserDev/almoaledrashdan_bot/main/setup.ps1 | iex
```
*(أو نزّل ملف `install.bat` من الريبو واضغط عليه ضغطة مزدوجة).*

### 📱 التشغيل على الهاتف (Android Termux / iOS):
- **أندرويد (عبر Termux + Ubuntu)**:
  1. ثبّت تطبيق **Termux** (من F-Droid) وامنحه استثناء البطارية + فعّل `termux-wake-lock`.
  2. شغّل داخله:
     ```bash
     pkg update && pkg install -y proot-distro curl git
     proot-distro install ubuntu
     proot-distro login ubuntu -- bash -c "apt update && apt install -y curl git unzip && curl -fsSL https://raw.githubusercontent.com/mostafaYasserDev/almoaledrashdan_bot/main/setup.sh | bash"
     ```
- **iPhone (iOS)**: لا يسمح iOS بتشغيل خدمات خلفية دائمة محلياً؛ الأفضل تشغيل البوت على لابتوب أو سيرفر (VPS) واستخدامه من تليجرام على الآيفون.

---

### 💡 ملاحظات سريعة:
- **إنشاء البوت في `@BotFather`**: أرسل `/newbot` ← اكتب **اسم البوت** ← اكتب **معرّف البوت** باللغة الإنجليزية منتهياً بـ `bot` أو `_bot` ← انسخ التوكن في واجهة الإعداد.
- **مزود الذكاء في OpenCode**: إذا كانت هذه أول مرة تثبّت فيها `opencode`، تأكد من ربط مزود الذكاء عبر الأمر `opencode auth` في الطرفية (أو استخدم الموديلات المجانية الافتراضية).
- **مفتاح Groq API (مجاني)**: يُستخدم لتفريغ الرسائل الصوتية، الريكوردات الطبيعية، اقتراحات الردود، وذكاء الجروبات/الزوار. احصل عليه مجاناً من [console.groq.com/keys](https://console.groq.com/keys) — ولتفعيل الصوت العربي الطبيعي اضغط **Accept Terms** لمرة واحدة على [صفحة Orpheus Arabic في Groq](https://console.groq.com/playground?model=canopylabs%2Forpheus-arabic-saudi).
- **التشغيل التلقائي عند إعادة تشغيل الجهاز**:
  - **Linux**: عبر `systemd --user` (`opencode-telegram.service`).
  - **macOS**: عبر `launchd` (`com.rashdan.bot.plist`).
  - **Windows**: عبر مجلد `Startup` (`RashdanBot.vbs`).

### 🌟 ادعم المشروع وتابعنا:
- ⭐ **أعجبك المشروع؟** لا تنسَ دعمنا بعمل **نجمة (Star)** على [المستودع في GitHub](https://github.com/mostafaYasserDev/almoaledrashdan_bot) — ده بيشجعنا نطور أكتر!
- 📢 **تابع قناتنا على تليجرام** لكل التحديثات والمشاريع الجديدة: **[t.me/mostafaYasserDev](https://t.me/mostafaYasserDev)**
- 🐞 **واجهت مشكلة أو عندك اقتراح؟** تواصل معنا مباشرة عبر: **[t.me/almoaledrashdan_bot?start=feedback](https://t.me/almoaledrashdan_bot?start=feedback)**

---

## 🧪 الاختبارات وفحص الأنواع

```bash
bun test
bunx tsc --noEmit
```
