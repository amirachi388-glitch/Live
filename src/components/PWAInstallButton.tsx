import { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  // Automatically suppress when already running in standalone PWA mode
  if (isInstalled) {
    return null;
  }

  // Chromium / Android / Desktop native install prompt
  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        data-testid="pwa-install-btn"
        className="flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/10 bg-[#0E111A] px-3 text-xs font-semibold text-[#F5F5F7] transition-colors hover:border-[#7AB8FF]/50 whitespace-nowrap"
      >
        <Download className="h-3.5 w-3.5 text-[#7AB8FF]" aria-hidden="true" />
        <span>تثبيت التطبيق</span>
      </button>
    );
  }

  // iOS Safari guided Add-to-Home-Screen instructions
  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          data-testid="pwa-ios-install-btn"
          className="flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/10 bg-[#0E111A] px-3 text-xs font-semibold text-[#F5F5F7] transition-colors hover:border-[#7AB8FF]/50 whitespace-nowrap"
        >
          <Download className="h-3.5 w-3.5 text-[#7AB8FF]" aria-hidden="true" />
          <span>تثبيت على iOS</span>
        </button>

        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="تثبيت بثّ الدار على الشاشة الرئيسية"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-5"
          >
            <div className="w-full max-w-sm rounded-3xl border border-white/12 bg-[#0B0E16] p-6 text-right">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-base font-bold text-[#F5F5F7]">
                  تثبيت «بثّ الدار» على جوالك
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="إغلاق"
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-[#0E111A] text-[#F5F5F7]/75"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <ol className="mt-4 space-y-3 text-sm leading-relaxed text-[#F5F5F7]/75">
                <li className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#0E111A] font-mono-num text-xs font-bold text-[#7AB8FF]">
                    1
                  </span>
                  <span>
                    اضغط على زر <strong className="text-[#F5F5F7]">المشاركة</strong>{' '}
                    <Share className="inline h-3.5 w-3.5 text-[#7AB8FF]" aria-hidden="true" /> في
                    شريط Safari.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#0E111A] font-mono-num text-xs font-bold text-[#7AB8FF]">
                    2
                  </span>
                  <span>
                    اختر <strong className="text-[#F5F5F7]">إضافة إلى الشاشة الرئيسية</strong>{' '}
                    (Add to Home Screen).
                  </span>
                </li>
              </ol>

              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-6 flex min-h-[46px] w-full items-center justify-center rounded-2xl bg-[#F5F5F7] text-sm font-bold text-[#040508]"
              >
                حسناً
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
