/**
 * Displays an in-page confirmation modal (safe for MV3 extension popups where
 * native window.confirm() can unexpectedly close the popup window).
 */
export function confirmAction({
  title = 'Xác nhận xoá',
  message = 'Bạn có chắc muốn thực hiện thao tác này?',
  confirmLabel = 'Xoá',
  cancelLabel = 'Huỷ'
} = {}) {
  return new Promise((resolve) => {
    const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const backdrop = document.createElement('div');
    backdrop.className = 'confirm-backdrop';

    const dialog = document.createElement('div');
    dialog.className = 'confirm-dialog';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'confirm-modal-title');
    dialog.setAttribute('aria-describedby', 'confirm-modal-desc');

    const heading = document.createElement('h3');
    heading.id = 'confirm-modal-title';
    heading.className = 'confirm-title';
    heading.textContent = title;

    const body = document.createElement('p');
    body.id = 'confirm-modal-desc';
    body.className = 'confirm-message';
    body.textContent = message;

    const actions = document.createElement('div');
    actions.className = 'confirm-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'confirm-btn';
    cancelBtn.textContent = cancelLabel;

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'confirm-btn danger';
    okBtn.textContent = confirmLabel;

    let settled = false;
    function finish(result) {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
      if (prevFocused && prevFocused.isConnected) prevFocused.focus();
      resolve(result);
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    }

    cancelBtn.addEventListener('click', () => finish(false));
    okBtn.addEventListener('click', () => finish(true));
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(false);
    });
    document.addEventListener('keydown', onKeyDown, true);

    actions.append(cancelBtn, okBtn);
    dialog.append(heading, body, actions);
    backdrop.append(dialog);
    document.body.append(backdrop);
    cancelBtn.focus();
  });
}
