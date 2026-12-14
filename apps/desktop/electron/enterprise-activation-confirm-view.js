async function renderConfirmation() {
  const view = await window.enterpriseConfirmation.load();
  const heading = document.querySelector("#heading");
  heading.textContent = view.heading;
  document.title = view.heading;
  const rows = document.querySelector("#servers");
  for (const { label, value, muted } of view.rows) {
    const row = document.createElement("div");
    const term = document.createElement("dt");
    const address = document.createElement("dd");
    term.textContent = label;
    address.textContent = value;
    if (muted) address.classList.add("muted");
    if (value.length > 50) address.tabIndex = 0;
    row.append(term, address);
    rows.append(row);
  }
  const warning = document.querySelector("#warning");
  if (view.crossDomainWarning) {
    warning.querySelector("span").textContent = view.crossDomainWarning;
    warning.hidden = false;
  }
  document.querySelector("#consent").textContent = view.consentLine;
  const cancel = document.querySelector("#cancel");
  const confirm = document.querySelector("#confirm");
  cancel.textContent = view.cancelLabel;
  confirm.textContent = view.confirmLabel;
  cancel.addEventListener("click", () => window.enterpriseConfirmation.decide("declined"));
  confirm.addEventListener("click", () => window.enterpriseConfirmation.decide("approved"));
  cancel.focus({ preventScroll: true });
  const height = Math.ceil(document.querySelector("main").getBoundingClientRect().height);
  await window.enterpriseConfirmation.resize(height);
}

void renderConfirmation();
