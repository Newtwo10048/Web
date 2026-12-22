// W08: native constraints, inline feedback, and text-only error messages.
export function prepareForm(form) {
  form.noValidate = true;
  for (const field of form.querySelectorAll('input,textarea,select')) {
    const error = document.createElement('small');
    error.id = `${field.id}-error`;
    error.className = 'field-error';
    error.setAttribute('aria-live', 'polite');
    field.after(error);
    field.setAttribute('aria-describedby', error.id);
    field.addEventListener('input', () => setError(field, ''));
  }
}
function setError(field, message) {
  document.getElementById(`${field.id}-error`).textContent = message;
  field.setAttribute('aria-invalid', String(!!message));
}
export function clearErrors(form) {
  form.querySelectorAll('input,textarea,select').forEach(field => setError(field, ''));
}
export function validateForm(form) {
  let first;
  for (const field of form.querySelectorAll('input,textarea,select')) {
    let message = '';
    if (!field.disabled) {
      if (field.type !== 'password') field.value = field.value.trim();
      const length = Array.from(field.value).length;
      if (field.required && !field.value.trim()) message = '此欄位必填。';
      else if (field.minLength > 0 && length < field.minLength) message = `請至少輸入 ${field.minLength} 個字元。`;
      else if (field.maxLength > 0 && length > field.maxLength) message = `最多輸入 ${field.maxLength} 個字元。`;
      else if (!field.validity.valid) message = field.type === 'email' ? '請輸入有效的 Email。' : '請確認格式與允許的數值範圍。';
    }
    setError(field, message);
    if (message && !first) first = field;
  }
  first?.focus();
  return !first;
}
export function serverErrors(form, errors = {}) {
  let first;
  for (const field of form.querySelectorAll('input,textarea,select')) {
    const key = field.id.slice(field.id.indexOf('-') + 1);
    if (typeof errors[key] === 'string' && !field.disabled) {
      setError(field, errors[key]);
      first ||= field;
    }
  }
  first?.focus();
}
