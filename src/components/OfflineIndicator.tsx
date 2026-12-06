import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pwa-offline-indicator"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-2xl border border-amber-400/30 bg-[#0B0E16] px-4 py-2.5 text-xs font-semibold text-amber-200"
    >
      <WifiOff className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
      <span>وضع عدم الاتصال — يُرجى التحقق من شبكة Wi-Fi</span>
    </div>
  );
}
