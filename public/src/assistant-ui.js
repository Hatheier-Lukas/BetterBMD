export function shouldSubmitAssistantOnEnter(event) {
  return event.key === "Enter" && !event.shiftKey && !event.isComposing;
}

export function createAssistantSubmitter(refreshAfterPost) {
  let inFlight = false;
  return async function submit(prompt, operation) {
    const normalizedPrompt = String(prompt ?? "").trim();
    if (!normalizedPrompt || inFlight) return null;
    inFlight = true;
    try {
      const result = await operation(normalizedPrompt);
      let refreshError = null;
      if (result?.status === "posted") {
        try {
          await refreshAfterPost();
        } catch (error) {
          refreshError = error;
        }
      }
      return { result, refreshError };
    } finally {
      inFlight = false;
    }
  };
}

export function assistantPostedConfirmation(result, accountName = (id) => id) {
  const booking = result?.booking ?? {};
  const voucherNumber = result?.entry?.voucherNumber ?? "Beleg";
  const grossAmount = new Intl.NumberFormat("de-AT", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(booking.grossAmount));
  return `${voucherNumber} gebucht · Konto ${accountName(booking.accountId)} · Gegenkonto ${accountName(booking.counterpartyAccountId)} · ${grossAmount} EUR.`;
}
