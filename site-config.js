/* ============================================================
   إعدادات S.O — كل اللي محتاج تعديل بعدين موجود هنا وبس.
   ============================================================ */
window.SO_CONFIG = {
  siteName: 'S.O',

  /* الإعلانات: خليها false لحد ما يبقى عندك حساب إعلانات وكود جاهز.
     لما تبقى true، المساحات الفاضية بتظهر في مكانها (ad-top / ad-mid / ad-bottom). */
  adsEnabled: false,

  /* معرّف الناشر (مثال: ca-pub-1234567890123456) — من لوحة شبكة الإعلانات. */
  adPublisher: '',

  /* إيميل التواصل اللي هيظهر في صفحة «تواصل». سيبيه فاضي وهو هيقول «قريباً». */
  contactEmail: ''
};

(function () {
  try {
    var c = window.SO_CONFIG;
    if (c.adsEnabled) {
      document.body.classList.add('ads-on');
      /* بانر الموافقة على الكوكيز — بيظهر مرة واحدة لكل جهاز */
      var key = 'so_consent_v1';
      var done = false;
      try { done = localStorage.getItem(key) === '1'; } catch (e) {}
      var box = document.getElementById('consent');
      if (box && !done) box.classList.add('on');
      var ok = document.getElementById('consentOk');
      if (ok) ok.addEventListener('click', function () {
        try { localStorage.setItem(key, '1'); } catch (e) {}
        if (box) box.classList.remove('on');
      });
    }
    var mail = document.getElementById('contactEmail');
    if (mail) {
      if (c.contactEmail) {
        mail.innerHTML = '<a href="mailto:' + c.contactEmail + '">' + c.contactEmail + '</a>';
      } else {
        mail.textContent = 'لسه مش متفعّل — قريباً.';
      }
    }
  } catch (e) { /* لو أي حاجة فشلت، الصفحة تكمل عادي */ }
})();
