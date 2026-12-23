// The message is only an invalidation. Never copy payroll records or login data to another tab.
const channelName = 'hrm-payroll-changed';
export function payrollSaved<T>(result: T): T {
  try {
    if (typeof window !== 'undefined' && window.BroadcastChannel) {
      const channel = new window.BroadcastChannel(channelName);
      channel.postMessage('changed');
      channel.close();
    }
  } catch { /* A browser restriction must not turn a successful save into a failed save. */ }
  return result;
}

export function listenForPayrollChanges(notify: () => void) {
  if (typeof window === 'undefined') return () => {};
  let channel: BroadcastChannel | undefined;
  try {
    channel = new window.BroadcastChannel(channelName);
    channel.onmessage = event => { if (event.data === 'changed') notify(); };
  } catch { /* Recheck on focus when the browser cannot notify the original tab. */ }
  if (!channel) window.addEventListener('focus', notify);
  return () => {
    channel?.close();
    window.removeEventListener('focus', notify);
  };
}
