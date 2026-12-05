type CaptureHTMLVideoElement = HTMLVideoElement & {
  captureStream?: (frameRate?: number) => MediaStream;
  mozCaptureStream?: (frameRate?: number) => MediaStream;
};

export interface SilentCaptureResult {
  videoEl: HTMLVideoElement;
  combinedStream: MediaStream;
  duration: number;
  setVolume: (volume: number) => void;
  setPrivateListening: (enabled: boolean) => void;
  dispose: () => void;
}

/**
 * Silent Phone Capture Engine:
 * Loads a local video file into a hidden <video> element and routes its audio
 * strictly through Web Audio API -> GainNode -> MediaStreamAudioDestinationNode
 * (disconnected from ctx.destination by default so the phone remains 100% silent
 * while the TV plays full audio).
 *
 * Calling `setPrivateListening(true)` connects the GainNode to `ctx.destination`
 * so the user can listen privately through phone headphones!
 */
export async function createSilentCaptureSession(
  file: File,
  mountContainer: HTMLElement | null,
  initialVolume = 1,
  initialPrivateListening = false
): Promise<SilentCaptureResult> {
  const objectUrl = URL.createObjectURL(file);

  const videoEl = document.createElement('video') as CaptureHTMLVideoElement;
  videoEl.src = objectUrl;
  videoEl.playsInline = true;
  videoEl.setAttribute('playsinline', '');
  videoEl.setAttribute('webkit-playsinline', '');
  videoEl.preload = 'auto';
  videoEl.crossOrigin = 'anonymous';
  videoEl.muted = false; // MUST stay unmuted for Web Audio API source to receive samples
  videoEl.volume = 1;
  // Keep video rendered invisibly in layout so browsers maintain smooth frame decode for captureStream
  videoEl.style.position = 'fixed';
  videoEl.style.width = '2px';
  videoEl.style.height = '2px';
  videoEl.style.opacity = '0.001';
  videoEl.style.pointerEvents = 'none';
  videoEl.style.bottom = '0';
  videoEl.style.right = '0';

  if (mountContainer) {
    mountContainer.appendChild(videoEl);
  } else {
    document.body.appendChild(videoEl);
  }

  let audioCtx: AudioContext | null = null;
  let sourceNode: MediaElementAudioSourceNode | null = null;
  let gainNode: GainNode | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  let capturedVideoStream: MediaStream | null = null;
  let combinedStream: MediaStream | null = null;
  let isPrivateListening = false;

  const cleanup = () => {
    try {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
      videoEl.remove();
    } catch {
      // ignore
    }

    if (combinedStream) {
      for (const track of combinedStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      combinedStream = null;
    }

    if (capturedVideoStream) {
      for (const track of capturedVideoStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      capturedVideoStream = null;
    }

    try {
      sourceNode?.disconnect();
      gainNode?.disconnect();
    } catch {
      // ignore
    }

    if (audioCtx && audioCtx.state !== 'closed') {
      audioCtx.close().catch(() => {});
    }
    audioCtx = null;

    URL.revokeObjectURL(objectUrl);
  };

  try {
    // Wait for metadata so duration & dimensions are available
    await new Promise<void>((resolve, reject) => {
      const onLoaded = () => {
        videoEl.removeEventListener('loadedmetadata', onLoaded);
        videoEl.removeEventListener('error', onError);
        resolve();
      };
      const onError = () => {
        videoEl.removeEventListener('loadedmetadata', onLoaded);
        videoEl.removeEventListener('error', onError);
        reject(new Error('تعذر قراءة ملف الفيديو على هذا المتصفح. جرّب ملف MP4 أو WebM.'));
      };
      if (videoEl.readyState >= 1) {
        resolve();
        return;
      }
      videoEl.addEventListener('loadedmetadata', onLoaded);
      videoEl.addEventListener('error', onError);
    });

    // Build Web Audio graph BEFORE play() so zero audio ever leaks to phone speakers
    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

    audioCtx = new AudioCtxCtor();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }

    sourceNode = audioCtx.createMediaElementSource(videoEl);
    gainNode = audioCtx.createGain();
    gainNode.gain.setValueAtTime(Math.min(1, Math.max(0, initialVolume)), audioCtx.currentTime);
    audioDest = audioCtx.createMediaStreamDestination();

    // Route ONLY to MediaStreamDestination (phone remains silent!)
    sourceNode.connect(gainNode);
    gainNode.connect(audioDest);

    if (initialPrivateListening) {
      gainNode.connect(audioCtx.destination);
      isPrivateListening = true;
    }

    // Start playback so captureStream produces active video tracks immediately
    await videoEl.play();

    const captureFn = videoEl.captureStream || videoEl.mozCaptureStream;
    if (!captureFn) {
      throw new Error(
        'هذا المتصفح لا يدعم التقاط بث الفيديو المحلي (captureStream). استخدم Chrome أو Firefox أو تبويب «رابط مباشر».'
      );
    }

    capturedVideoStream = captureFn.call(videoEl, 30);

    // Wait briefly if video tracks populate asynchronously on the first decoded frame
    if (capturedVideoStream.getVideoTracks().length === 0) {
      await new Promise<void>((resolve) => {
        const timeout = window.setTimeout(resolve, 400);
        const onAddTrack = () => {
          window.clearTimeout(timeout);
          capturedVideoStream?.removeEventListener('addtrack', onAddTrack);
          resolve();
        };
        capturedVideoStream?.addEventListener('addtrack', onAddTrack);
      });
    }

    const videoTracks = capturedVideoStream.getVideoTracks();
    const audioTracks = audioDest.stream.getAudioTracks();

    if (videoTracks.length === 0) {
      throw new Error('لم يتم العثور على مسار فيديو قابل للبث داخل هذا الملف.');
    }

    combinedStream = new MediaStream([...videoTracks, ...audioTracks]);

    return {
      videoEl,
      combinedStream,
      duration: Number.isFinite(videoEl.duration) ? videoEl.duration : 0,
      setVolume: (vol: number) => {
        if (!gainNode || !audioCtx) return;
        const clamped = Math.min(1, Math.max(0, vol));
        gainNode.gain.setTargetAtTime(clamped, audioCtx.currentTime, 0.015);
      },
      setPrivateListening: (enabled: boolean) => {
        if (!gainNode || !audioCtx || enabled === isPrivateListening) return;
        if (enabled) {
          gainNode.connect(audioCtx.destination);
        } else {
          try {
            gainNode.disconnect(audioCtx.destination);
          } catch {
            // Re-establish clean connection to audioDest only
            gainNode.disconnect();
            if (audioDest) {
              gainNode.connect(audioDest);
            }
          }
        }
        isPrivateListening = enabled;
      },
      dispose: cleanup,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}
