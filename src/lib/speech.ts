// Browser Web Speech API helper for Bangla & English voice input and TTS reply

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  onresult: ((ev: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function startVoiceRecognition(options: {
  lang: 'bn-BD' | 'en-US';
  onTranscript: (text: string) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}): () => void {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!Ctor) {
    options.onError('Voice input is not supported in this browser. Try Chrome or Edge.');
    options.onEnd();
    return () => {};
  }

  const recognition = new Ctor();
  recognition.lang = options.lang;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  recognition.continuous = false;

  recognition.onresult = (event) => {
    const first = event.results?.[0]?.[0]?.transcript?.trim();
    if (first) {
      options.onTranscript(first);
    }
  };

  recognition.onerror = (event) => {
    if (event.error === 'not-allowed') {
      options.onError('Microphone permission denied. Allow microphone access to use voice commands.');
    } else if (event.error === 'no-speech') {
      options.onError('No speech detected. Tap the microphone and try again.');
    } else if (event.error !== 'aborted') {
      options.onError(`Voice recognition error (${event.error}).`);
    }
  };

  recognition.onend = () => {
    options.onEnd();
  };

  try {
    recognition.start();
  } catch {
    options.onError('Could not start microphone listening.');
    options.onEnd();
  }

  return () => {
    try {
      recognition.stop();
    } catch {
      // ignore already stopped
    }
  };
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function speakText(
  text: string,
  langHint: 'bn-BD' | 'en-US',
  callbacks?: { onStart?: () => void; onEnd?: () => void }
): void {
  if (!isSpeechSynthesisSupported()) {
    callbacks?.onEnd?.();
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const cleaned = text.replace(/[*#_`]/g, '').trim();
    if (!cleaned) {
      callbacks?.onEnd?.();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(cleaned);
    const hasBangla = /[\u0980-\u09FF]/.test(cleaned);
    const targetLang = hasBangla ? 'bn-BD' : langHint;
    utterance.lang = targetLang;
    utterance.rate = 1.02;

    const voices = window.speechSynthesis.getVoices();
    const match =
      voices.find((v) => v.lang.toLowerCase().startsWith(hasBangla ? 'bn' : 'en')) ??
      voices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase());
    if (match) {
      utterance.voice = match;
    }

    utterance.onstart = () => callbacks?.onStart?.();
    utterance.onend = () => callbacks?.onEnd?.();
    utterance.onerror = () => callbacks?.onEnd?.();

    window.speechSynthesis.speak(utterance);
  } catch {
    callbacks?.onEnd?.();
  }
}

export function stopSpeaking(): void {
  if (isSpeechSynthesisSupported()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}
