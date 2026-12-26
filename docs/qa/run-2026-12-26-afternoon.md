# رن بعد الظهر — ٢٦ ديسمبر ٢٠٢٦

- اللايف قبل الرن: `app.js?v=425` · بعده: **`app.js?v=426`** (نسخة `5cc46f45d305db81`)
- الـpreview: https://dracula-chat--states-wip-wdau2jn9.web.app (v426، ٧ أيام)
- المحادثة: `LvIe7K8YnnXLjUNmnwLh5zqsDou2_rGGxdk2S7NUR5wf9lrWqw8AlGSf1` (اتنضفت قبل وبعد: ٢٣ + ٤ رسالة اتمسحوا)

| الفيكستشر | النسخة | التصنيف | التفصيل |
|---|---|---|---|
| dup | v425 | **مقاس** | ٤/٤ × رنّين · الإزالة من الطابور ٠.٠ ثانية |
| states | v425 | فاشل | ٢/٤ × رنّين (الكود مش منزّل) |
| states | preview v426 | **مقاس** | ٤/٤ × رنّين |
| states | لايف v426 | **مقاس** | ٤/٤ × رنّين |
| retry | v425 | **مقاس** | ٤/٤ × رنّين |
| retry | لايف v426 | **مقاس** | ٤/٤ × رنّين |
| dup | لايف v426 | **مقاس** | ٤/٤ × رنّين |

**الإجمالي بعد النشر:** مقاس ٣ · فاشل ٠ · متختبرش ٠. smoke ٦/٦ · guard ١٩/١٩ على v426.

## ملاحظات تشغيلية
- `firebase hosting:channel:deploy` بيرفض على المشروع ده (`Hosting site or target hosting not detected`) حتى مع `site` و`.firebaserc`، والـSA مش عنده `serviceusage.serviceUsageConsumer`. البديل الشغال: `python3 deploy.py <dir> --channel=<name>` (مسار REST).
- اللايف اتنشر من `web/` عند commit `cc61697` فقط، عشان المنزّل = المقاس بالظبط. ميزات ٢٥ ديسمبر (مقارنة نسختين · منع حفظ المحتوى · تنبيه الاستهلاك) لسه على `states-wip` ومش منزّلة.
- `main` بقى مطابق للايف: commit `ebffe36`.
- الفيكستشر بقى بيخرج من المحادثة بـ`#back-btn` (مش `history.back`، اللي كان بيطلع من أصل التطبيق ويخلي `localStorage` غير مقروء).
