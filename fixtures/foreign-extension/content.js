// Acts like another extension's page overlay, on pages opened with ?foreign=<variant>.
const variant = new URL(location.href).searchParams.get('foreign');
if (variant) {
  const url = chrome.runtime.getURL('frame.html');
  const frame = document.createElement('iframe');
  if (variant !== 'script-url') frame.src = variant === 'slow-unload' ? `${url}#slow` : url;
  document.body.append(frame);
  if (variant === 'script-url') frame.contentWindow.location.replace(url);
  if (variant === 're-added') {
    new MutationObserver(() => frame.isConnected || document.body.append(frame)).observe(document, { childList: true, subtree: true });
  }
}
