import type { WebRtcChannelMessage } from "../types/v060";

export type WebRtcSessionState = "idle" | "connecting" | "open" | "closed" | "unsupported" | "error";

export interface WebRtcSessionOptions {
  iceServers?: RTCIceServer[];
  channelLabel?: string;
  iceGatherTimeoutMs?: number;
  onMessage?: (msg: WebRtcChannelMessage) => void;
  onStateChange?: (state: WebRtcSessionState) => void;
}

let msgSeq = 0;

function hasWebRtcSupport(): boolean {
  return typeof globalThis !== "undefined" && typeof globalThis.RTCPeerConnection === "function";
}

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener("icegatheringstatechange", onChange);
      clearTimeout(timer);
      resolve();
    };
    const onChange = () => { if (pc.iceGatheringState === "complete") finish(); };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

export class WebRtcDebugSession {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private state: WebRtcSessionState = "idle";
  private readonly messages: WebRtcChannelMessage[] = [];
  private readonly iceServers: RTCIceServer[];
  private readonly channelLabel: string;
  private readonly iceGatherTimeoutMs: number;
  private readonly onMessage?: (msg: WebRtcChannelMessage) => void;
  private readonly onStateChange?: (state: WebRtcSessionState) => void;

  constructor(options: WebRtcSessionOptions = {}) {
    this.iceServers = options.iceServers ?? [{ urls: "stun:stun.l.google.com:19302" }];
    this.channelLabel = options.channelLabel ?? "apiforge-data";
    this.iceGatherTimeoutMs = options.iceGatherTimeoutMs ?? 800;
    this.onMessage = options.onMessage;
    this.onStateChange = options.onStateChange;
  }

  getState(): WebRtcSessionState {
    return this.state;
  }

  getMessages(): WebRtcChannelMessage[] {
    return [...this.messages];
  }

  private setState(next: WebRtcSessionState): void {
    this.state = next;
    this.onStateChange?.(next);
  }

  private emit(direction: WebRtcChannelMessage["direction"], text: string): WebRtcChannelMessage {
    const msg: WebRtcChannelMessage = { id: `rtc-${++msgSeq}`, direction, text, timestampMs: Date.now() };
    this.messages.push(msg);
    this.onMessage?.(msg);
    return msg;
  }

  private ensurePeer(): RTCPeerConnection | null {
    if (!hasWebRtcSupport()) {
      this.setState("unsupported");
      this.emit("system", "WebRTC peer connection is unavailable in this environment.");
      return null;
    }
    if (this.pc) return this.pc;
    const pc = new globalThis.RTCPeerConnection({ iceServers: this.iceServers });
    pc.ondatachannel = (ev) => this.attachChannel(ev.channel);
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === "connected") this.setState("open");
      else if (s === "failed") this.setState("error");
      else if (s === "closed" || s === "disconnected") this.setState("closed");
    };
    this.pc = pc;
    return pc;
  }

  private attachChannel(channel: RTCDataChannel): void {
    this.dc = channel;
    channel.onopen = () => {
      this.setState("open");
      this.emit("system", `DataChannel "${channel.label}" opened.`);
    };
    channel.onclose = () => {
      if (this.state !== "closed") this.setState("closed");
      this.emit("system", `DataChannel "${channel.label}" closed.`);
    };
    channel.onerror = () => {
      this.setState("error");
      this.emit("system", "DataChannel encountered a transport error.");
    };
    channel.onmessage = (ev) => {
      this.emit("remote", typeof ev.data === "string" ? ev.data : String(ev.data ?? ""));
    };
  }

  async createOffer(): Promise<string> {
    const pc = this.ensurePeer();
    if (!pc) return "";
    try {
      this.setState("connecting");
      if (!this.dc) this.attachChannel(pc.createDataChannel(this.channelLabel));
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceGathering(pc, this.iceGatherTimeoutMs);
      this.emit("system", "Local SDP offer created.");
      return pc.localDescription?.sdp ?? offer.sdp ?? "";
    } catch (err) {
      this.setState("error");
      this.emit("system", `Offer failed: ${err instanceof Error ? err.message : String(err)}`);
      return "";
    }
  }

  async acceptOfferAndCreateAnswer(offerSdp: string): Promise<string> {
    const pc = this.ensurePeer();
    if (!pc) return "";
    try {
      this.setState("connecting");
      await pc.setRemoteDescription({ type: "offer", sdp: offerSdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIceGathering(pc, this.iceGatherTimeoutMs);
      this.emit("system", "Local SDP answer created.");
      return pc.localDescription?.sdp ?? answer.sdp ?? "";
    } catch (err) {
      this.setState("error");
      this.emit("system", `Answer failed: ${err instanceof Error ? err.message : String(err)}`);
      return "";
    }
  }

  async applyRemoteAnswer(answerSdp: string): Promise<boolean> {
    if (!this.pc) {
      if (!hasWebRtcSupport()) this.setState("unsupported");
      return false;
    }
    try {
      await this.pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
      this.emit("system", "Remote SDP answer applied.");
      return true;
    } catch (err) {
      this.setState("error");
      this.emit("system", `Apply answer failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  send(text: string): boolean {
    if (!this.dc || this.dc.readyState !== "open") return false;
    try {
      this.dc.send(text);
      this.emit("local", text);
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    try { this.dc?.close(); } catch { /* ignore */ }
    try { this.pc?.close(); } catch { /* ignore */ }
    this.dc = null;
    this.pc = null;
    this.setState("closed");
  }
}
