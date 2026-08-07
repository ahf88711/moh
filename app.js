(function () {
  "use strict";

  const inputText = document.getElementById("inputText");
  const summarizeBtn = document.getElementById("summarizeBtn");
  const clearBtn = document.getElementById("clearBtn");
  const sampleBtn = document.getElementById("sampleBtn");
  const charCount = document.getElementById("charCount");
  const resultSection = document.getElementById("resultSection");
  const summaryList = document.getElementById("summaryList");
  const resultMeta = document.getElementById("resultMeta");
  const copyBtn = document.getElementById("copyBtn");
  const copyStatus = document.getElementById("copyStatus");
  const errorMsg = document.getElementById("errorMsg");

  const SAMPLE_TEXT =
    "عقدت الشركة اجتماعًا يوم الأحد 12/5/2024 بحضور المهندس أحمد العتيبي والدكتور سارة الخطيب. " +
    "وبلغ إجمالي المبيعات 250,000 ريال خلال الربع الأول بزيادة 18% عن العام الماضي. " +
    "كما أعلن الرئيس التنفيذي عن افتتاح فرع جديد في الرياض في يونيو المقبل. " +
    "من جهة أخرى، أشار الفريق المالي إلى أن التكاليف التشغيلية انخفضت بنسبة 7%. " +
    "وفي ختام الاجتماع تقرر إطلاق حملة تسويقية جديدة بقيمة 40 ألف ريال. " +
    "وأكد الحضور أهمية تحسين خدمة العملاء خلال الأشهر القادمة.";

  const LENGTH_LABELS = {
    short: "مختصر",
    medium: "متوسط",
    detailed: "مفصل",
  };

  function getLength() {
    const selected = document.querySelector('input[name="length"]:checked');
    return selected ? selected.value : "medium";
  }

  function formatCount(n) {
    return n.toLocaleString("ar-EG");
  }

  function updateMeta() {
    const n = inputText.value.length;
    charCount.textContent = formatCount(n) + " حرف";
    clearBtn.hidden = n === 0;
  }

  function showError(message) {
    errorMsg.hidden = !message;
    errorMsg.textContent = message || "";
  }

  function hideResult() {
    resultSection.hidden = true;
    summaryList.innerHTML = "";
    if (resultMeta) resultMeta.textContent = "";
    copyStatus.textContent = "";
  }

  function renderSummary(bullets, meta) {
    summaryList.innerHTML = "";
    for (const item of bullets) {
      const li = document.createElement("li");
      li.textContent = item;
      summaryList.appendChild(li);
    }
    resultSection.hidden = false;
    copyStatus.textContent = "";

    if (resultMeta && meta) {
      const lenLabel = LENGTH_LABELS[meta.length] || meta.length;
      resultMeta.textContent =
        "عدد النقاط: " +
        formatCount(bullets.length) +
        " · الطول: " +
        lenLabel +
        (meta.sentences ? " · من " + formatCount(meta.sentences) + " جملة" : "");
    }
  }

  function getSummaryPlainText() {
    const items = Array.from(summaryList.querySelectorAll("li")).map(
      (li) => "• " + li.textContent
    );
    return items.join("\n");
  }

  async function copySummary() {
    const text = getSummaryPlainText();
    if (!text) return;

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      copyStatus.textContent = "تم نسخ الملخص";
      setTimeout(() => {
        if (copyStatus.textContent === "تم نسخ الملخص") copyStatus.textContent = "";
      }, 2000);
    } catch (err) {
      copyStatus.textContent = "تعذر النسخ — حدّد النص وانسخه يدويًا";
    }
  }

  function runSummarize() {
    showError("");
    copyStatus.textContent = "";

    const text = inputText.value.trim();
    if (!text) {
      hideResult();
      showError("الرجاء لصق نص أولاً.");
      inputText.focus();
      return;
    }

    if (text.length < 20) {
      hideResult();
      showError("النص قصير جدًا. ألصق رسالة أطول قليلًا للحصول على ملخص مفيد.");
      return;
    }

    summarizeBtn.disabled = true;
    summarizeBtn.textContent = "جاري التلخيص...";

    requestAnimationFrame(() => {
      try {
        if (!window.ArabicSummarizer || typeof window.ArabicSummarizer.summarize !== "function") {
          hideResult();
          showError("تعذر تحميل محرك التلخيص. حدّث الصفحة وحاول مجددًا.");
          return;
        }

        const result = window.ArabicSummarizer.summarize(text, getLength());
        if (!result.bullets || result.bullets.length === 0) {
          hideResult();
          showError("لم نتمكن من استخراج نقاط واضحة. جرّب نصًا أوضح أو أطول.");
          return;
        }
        renderSummary(result.bullets, result.meta);
        resultSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } catch (e) {
        hideResult();
        showError("حدث خطأ أثناء التلخيص. حاول مرة أخرى.");
        console.error(e);
      } finally {
        summarizeBtn.disabled = false;
        summarizeBtn.textContent = "تلخيص";
      }
    });
  }

  inputText.addEventListener("input", updateMeta);

  clearBtn.addEventListener("click", () => {
    inputText.value = "";
    updateMeta();
    hideResult();
    showError("");
    inputText.focus();
  });

  if (sampleBtn) {
    sampleBtn.addEventListener("click", () => {
      inputText.value = SAMPLE_TEXT;
      updateMeta();
      showError("");
      hideResult();
      inputText.focus();
    });
  }

  summarizeBtn.addEventListener("click", runSummarize);
  copyBtn.addEventListener("click", copySummary);

  inputText.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      runSummarize();
    }
  });

  updateMeta();
})();
