# هل الطبقة المجانية تستحمل «بحث دلالي» و«ملصقات مولدة»؟

المرجع الحالي: التطبيق بيستخدم `gemini-2.0-flash` عن طريق وسيط Cloudflare Worker (المفتاح مش بيوصل للمتصفح).

## ١) بحث دلالي — ينفع مجانًا
- محتاج **embeddings**، مش توليد نص. موديلات `gemini-embedding-001` و`gemini-embedding-2` موجودة في جدول الأسعار وعمود «Free Tier» فيها **Free of charge**.
- الطبقة المجانية موجودة من غير بطاقة، والترقية لمدفوعة بتحتاج تفعيل الفوترة في AI Studio (يعني مفيش سحب تلقائي).
- الحدود بتتحسب لكل مشروع (RPM/TPM/RPD) وبتترجع `RESOURCE_EXHAUSTED` لو اتعدّت.
- **عشان يفضل مجاني فعليًا:** الـembedding يتعمل مرة ويتكاش على الجهاز (localStorage/IndexedDB)، والتشابه (cosine) يتحسب في المتصفح. كده **صفر كتابة على Firestore** وصفر تكلفة تخزين، والنداءات تبقى بالعشرات في اليوم مش بالآلاف.
- البديل الغلط: تخزين متجه لكل رسالة في Firestore = كتابة إضافية لكل رسالة، وده هيخبط في سقف ٢٠ ألف كتابة/يوم بسرعة.

المصادر: https://ai.google.dev/gemini-api/docs/pricing · https://ai.google.dev/gemini-api/docs/rate-limits

## ٢) ملصقات مولدة — **مش هنبنيها**
سببين، والتاني هو القاتل:
1. **التوليد نفسه:** أحدث موديل صور (`gemini-nano-banana-3`) مكتوب صريح في جدول الحدود إنه **«Not supported» على الطبقة المجانية**. الموديلات الأقدم ليها سماحيات صغيرة، و`gemini-2.5-flash-image` كمان متوقف (shutdown 15 مارس 2027).
2. **مكان التخزين:** Cloud Storage for Firebase **بيتطلب خطة Blaze** (بطاقة) — «a requirement to use Cloud Storage for Firebase»، وفي جدول الأسعار خانة Storage على Spark = **Not applicable**. والبديل (base64 جوه Firestore) بيستهلك الـ1GiB المجاني وبيضاعف القراءات، وده مش مقبول لتطبيق شات.

**القرار:** «ملصقات وميمز مولدة» تتشال من القايمة (مش «فاضل للأبد»). لو المستخدم طلبها بعدين، الحل المجاني الوحيد هو توليد-وإرسال-من-غير-تخزين دائم، وده قراره.

المصادر: https://firebase.google.com/docs/storage/web/start · https://firebase.google.com/pricing · https://ai.google.dev/gemini-api/docs/rate-limits
