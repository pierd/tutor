import { useSyncExternalStore } from "react";

// App-wide audio player: only one clip plays at a time. Each caller passes an
// `owner` id so the control that started a clip can show pause/stop for it.

type State = { owner: string | null; playing: boolean };

let audio: HTMLAudioElement | null = null;
let state: State = { owner: null, playing: false };
const listeners = new Set<() => void>();

// iOS Safari 16.4+: the "playback" session plays through the mute switch
// (like a media app). Every clip starts from a tap, so that's what we want.
// The recorder switches to "play-and-record" while the mic is open.
type AudioSessionType = "auto" | "playback" | "play-and-record";
export function setAudioSession(type: AudioSessionType) {
  const session = (navigator as { audioSession?: { type: AudioSessionType } })
    .audioSession;
  if (session && session.type !== type) session.type = type;
}

function set(next: State) {
  state = next;
  listeners.forEach((listener) => listener());
}

// `onEnd` fires only when the clip plays to the end (not when stopped).
export function playAudio(
  url: string,
  { owner, rate = 1, onEnd }: { owner: string; rate?: number; onEnd?: () => void },
) {
  stopAudio();
  setAudioSession("playback");
  const clip = new Audio(url);
  clip.preservesPitch = true;
  clip.playbackRate = rate;
  clip.onplay = () => audio === clip && set({ owner, playing: true });
  clip.onpause = () => audio === clip && set({ owner, playing: false });
  clip.onended = () => {
    if (audio !== clip) return;
    stopAudio();
    onEnd?.();
  };
  audio = clip;
  set({ owner, playing: true });
  void clip.play().catch(() => {
    if (audio !== clip) return;
    stopAudio();
    onEnd?.();
  });
}

export function pauseAudio() {
  audio?.pause();
}

export function resumeAudio() {
  setAudioSession("playback");
  void audio?.play();
}

export function rewindAudio(seconds = 5) {
  if (audio) audio.currentTime = Math.max(0, audio.currentTime - seconds);
}

export function stopAudio() {
  if (audio) {
    const clip = audio;
    audio = null;
    clip.pause();
  }
  if (state.owner !== null) set({ owner: null, playing: false });
}

export function currentAudioOwner() {
  return state.owner;
}

export function useAudioState() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}
