import { useRef, useState } from 'react';
import { Captions, FileText, Minus, Plus, RotateCcw, Upload, X } from 'lucide-react';
import type { SubtitleCue, SubtitleSettings, SubtitleSize } from '../types/cast';
import { decodeSubtitleBuffer, parseSubtitles } from '../utils/subtitles';
import { formatOffsetLabel, triggerHaptic } from '../utils/media';
import { OdometerText } from './OdometerText';
import { SpringButton } from './SpringButton';

interface SubtitleDrawerProps {
  open: boolean;
  onClose: () => void;
  settings: SubtitleSettings;
  cueCount: number;
  detectedEncoding: string | null;
  onLoadSubtitles: (cues: SubtitleCue[], filename: string, encoding: string) => void;
  onUpdateSettings: (partial: Partial<SubtitleSettings>) => void;
  onClearSubtitles: () => void;
}

const SIZE_OPTIONS: { value: SubtitleSize; label: string }[] = [
  { value: 'sm', label: 'صغير' },
  { value: 'md', label: 'متوسط' },
  { value: 'lg', label: 'كبير' },
];

export function SubtitleDrawer({
  open,
  onClose,
  settings,
  cueCount,
  detectedEncoding,
  onLoadSubtitles,
  onUpdateSettings,
  onClearSubtitles,
}: SubtitleDrawerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    try {
      const buffer = await file.arrayBuffer();
      const { text, encoding } = decodeSubtitleBuffer(buffer);
      const cues = parseSubtitles(text);
      if (cues.length === 0) {
        setErrorMsg('لم يتم العثور على أسطر ترجمة صالحة داخل الملف. تأكد أنه بصيغة .srt أو .vtt');
        return;
      }
      triggerHaptic([8, 25, 8]);
      onLoadSubtitles(cues, file.name, encoding);
    } catch {
      setErrorMsg('تعذرت قراءة ملف الترجمة. حاول اختيار ملف آخر.');
    }
  };

  const adjustOffset = (delta: number) => {
    const next = Math.round((settings.offsetSec + delta) * 10) / 10;
    onUpdateSettings({ offsetSec: next });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="إدارة الترجمة"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* 100% opaque #0B0E16 drawer — zero backdrop-filter */}
      <div className="w-full max-w-lg rounded-t-3xl border border-white/10 bg-[#0B0E16] p-6 sm:rounded-3xl">
        {/* Handle bar */}
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-white/15 sm:hidden" aria-hidden="true" />

        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Captions className="h-5 w-5 text-[#7AB8FF]" aria-hidden="true" />
            <h2 className="text-lg font-semibold text-[#F5F5F7]">إدارة الترجمة</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق درج الترجمة"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/8 bg-[#0E111A] text-[#F5F5F7]/75 transition-colors hover:text-[#F5F5F7]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* File Picker Section */}
        <div className="mt-5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".srt,.vtt,text/vtt,application/x-subrip,text/plain"
            onChange={handleFileChange}
            className="sr-only"
            aria-label="اختيار ملف ترجمة SRT أو VTT"
          />

          <SpringButton
            onClick={() => fileInputRef.current?.click()}
            className="flex min-h-[54px] w-full items-center justify-center gap-3 rounded-2xl border border-white/10 bg-[#0E111A] px-4 py-3 text-sm font-semibold text-[#F5F5F7] transition-colors hover:border-[#7AB8FF]/45"
          >
            <Upload className="h-4 w-4 text-[#7AB8FF]" aria-hidden="true" />
            <span>اختيار ملف ترجمة (.srt أو .vtt)</span>
          </SpringButton>

          {settings.filename && cueCount > 0 ? (
            <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-[#040508] px-3.5 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 shrink-0 text-[#7AB8FF]" aria-hidden="true" />
                  <p dir="ltr" className="truncate text-left text-xs font-medium text-[#F5F5F7]">
                    {settings.filename}
                  </p>
                </div>
                <p className="mt-1 text-xs text-[#F5F5F7]/55 tabular-nums">
                  {cueCount} سطر
                  {detectedEncoding ? (
                    <>
                      <span className="mx-1.5" aria-hidden="true">
                        ·
                      </span>
                      <span dir="ltr" className="font-mono-num">
                        {detectedEncoding.toUpperCase()}
                      </span>
                    </>
                  ) : null}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(5);
                  onClearSubtitles();
                }}
                className="min-h-[38px] shrink-0 rounded-lg px-2.5 text-xs font-medium text-[#F5F5F7]/60 transition-colors hover:text-[#F5F5F7]"
              >
                إزالة
              </button>
            </div>
          ) : (
            <p className="mt-2.5 text-xs text-[#F5F5F7]/50">
              يدعم الترميز العربي UTF-8 و Windows-1256 تلقائياً دون تكسّر الحروف.
            </p>
          )}

          {errorMsg && (
            <p role="alert" className="mt-2.5 text-xs font-medium text-rose-400">
              {errorMsg}
            </p>
          )}
        </div>

        {/* Toggle Show / Hide */}
        <div className="mt-5 flex items-center justify-between border-t border-white/8 pt-5">
          <span className="text-sm font-medium text-[#F5F5F7]">عرض الترجمة على التلفاز</span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.enabled}
            aria-label="تفعيل أو إيقاف عرض الترجمة على التلفاز"
            onClick={() => {
              triggerHaptic(6);
              onUpdateSettings({ enabled: !settings.enabled });
            }}
            className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border transition-colors ${
              settings.enabled
                ? 'border-[#7AB8FF]/50 bg-[#7AB8FF]/25'
                : 'border-white/10 bg-[#0E111A]'
            }`}
          >
            <span
              className="inline-block h-6 w-6 rounded-full bg-[#F5F5F7] will-change-transform"
              style={{
                transform: settings.enabled ? 'translate3d(-26px, 0, 0)' : 'translate3d(-4px, 0, 0)',
                transition: 'transform 200ms cubic-bezier(0.16, 1, 0.3, 1)',
              }}
            />
          </button>
        </div>

        {/* Sync Offset Odometer Stepper */}
        <div className="mt-5 border-t border-white/8 pt-5">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm font-medium text-[#F5F5F7]">تزامن الترجمة</span>
            {settings.offsetSec !== 0 && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(5);
                  onUpdateSettings({ offsetSec: 0 });
                }}
                className="flex min-h-[34px] items-center gap-1 text-xs font-medium text-[#7AB8FF] hover:text-[#F5F5F7]"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>تصفير</span>
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/8 bg-[#0E111A] p-2">
            <SpringButton
              onClick={() => adjustOffset(-0.5)}
              aria-label="تقديم الترجمة نصف ثانية"
              className="flex min-h-[48px] min-w-[76px] items-center justify-center gap-1.5 rounded-xl bg-[#040508] px-3 text-sm font-semibold text-[#F5F5F7]"
            >
              <Minus className="h-4 w-4 text-[#7AB8FF]" aria-hidden="true" />
              <span dir="ltr" className="font-mono-num">
                0.5s
              </span>
            </SpringButton>

            <div className="flex flex-1 justify-center">
              <OdometerText
                value={formatOffsetLabel(settings.offsetSec)}
                className="text-xl font-semibold text-[#F5F5F7]"
                staggerMs={20}
                ariaLabel={`إزاحة الترجمة ${formatOffsetLabel(settings.offsetSec)}`}
              />
            </div>

            <SpringButton
              onClick={() => adjustOffset(0.5)}
              aria-label="تأخير الترجمة نصف ثانية"
              className="flex min-h-[48px] min-w-[76px] items-center justify-center gap-1.5 rounded-xl bg-[#040508] px-3 text-sm font-semibold text-[#F5F5F7]"
            >
              <Plus className="h-4 w-4 text-[#7AB8FF]" aria-hidden="true" />
              <span dir="ltr" className="font-mono-num">
                0.5s
              </span>
            </SpringButton>
          </div>
        </div>

        {/* Subtitle Font Size */}
        <div className="mt-5 border-t border-white/8 pt-5">
          <span className="mb-3 block text-sm font-medium text-[#F5F5F7]">حجم خط الترجمة</span>
          <div className="grid grid-cols-3 gap-2 rounded-2xl border border-white/8 bg-[#040508] p-1.5">
            {SIZE_OPTIONS.map((opt) => {
              const active = settings.fontSize === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    triggerHaptic(5);
                    onUpdateSettings({ fontSize: opt.value });
                  }}
                  className={`min-h-[44px] rounded-xl text-sm font-semibold transition-colors ${
                    active
                      ? 'bg-[#F5F5F7] text-[#040508]'
                      : 'text-[#F5F5F7]/65 hover:text-[#F5F5F7]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
