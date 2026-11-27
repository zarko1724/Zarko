import { useCallback, useEffect, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  limitToLast,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import type {
  ChatMessage,
  MediaSource,
  Participant,
  PlaybackState,
  PlaybackUpdatePayload,
  QualityPreset,
  RoomState,
} from '../../shared/types';
import { db, formatFirebaseError } from '../lib/firebase';
import {
  applyCinemaSenderQuality,
  getDisplayMediaConstraints,
  ICE_SERVERS,
} from '../lib/webrtcConfig';

interface SignalingSDP {
  type: 'offer' | 'answer';
  sdp: string;
  fromId: string;
  seq: number;
}

interface PeerEntry {
  pc: RTCPeerConnection;
  callId: string;
  isInitialCaller: boolean;
  makingOffer: boolean;
  pendingNegotiation: boolean;
  hasCompletedInitialHandshake: boolean;
  localSeq: number;
  lastHandledOfferSeq: number;
  lastHandledAnswerSeq: number;
  pendingCandidates: RTCIceCandidateInit[];
  camSenders: RTCRtpSender[];
  cinemaSenders: RTCRtpSender[];
  rawStreams: Map<string, MediaStream>;
  unsubscribers: Unsubscribe[];
  signalQueue: Promise<void>;
}

interface UseWatchPartyOptions {
  roomId: string;
  displayName: string;
  participantId: string;
  initialMicOn?: boolean;
  initialCamOn?: boolean;
  isChatOpen: boolean;
}

function formatMediaPermissionError(err: unknown, deviceLabel: string): string {
  console.error(`[Zarko Studio ${deviceLabel} Error]`, err);
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name?: unknown }).name || '');
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return `${deviceLabel} permission denied. Please allow access in your browser settings.`;
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return `No ${deviceLabel.toLowerCase()} device was found on this system.`;
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return `${deviceLabel} is already in use by another application.`;
    }
  }
  return `Unable to access ${deviceLabel.toLowerCase()}.`;
}

export function useWatchParty({
  roomId,
  displayName,
  participantId,
  initialMicOn = true,
  initialCamOn = false,
  isChatOpen,
}: UseWatchPartyOptions) {
  const [joinError, setJoinError] = useState<string | null>(null);
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);

  const [micOn, setMicOn] = useState(initialMicOn);
  const [camOn, setCamOn] = useState(initialCamOn);
  const [quality, setQualityState] = useState<QualityPreset>('auto');
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);

  const [localCamStream, setLocalCamStream] = useState<MediaStream | null>(null);
  const [localCinemaStream, setLocalCinemaStream] = useState<MediaStream | null>(null);
  const [remoteCamStreams, setRemoteCamStreams] = useState<Record<string, MediaStream>>({});
  const [remoteCinemaStream, setRemoteCinemaStream] = useState<MediaStream | null>(null);
  const [streamRevision, setStreamRevision] = useState(0);

  const peersRef = useRef<Map<string, PeerEntry>>(new Map());
  const localCamStreamRef = useRef<MediaStream | null>(null);
  const localCinemaStreamRef = useRef<MediaStream | null>(null);
  const roomStateRef = useRef<RoomState | null>(null);
  const qualityRef = useRef<QualityPreset>('auto');
  const isChatOpenRef = useRef(isChatOpen);
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const initialMessagesLoadedRef = useRef(false);
  const cleanedUpRef = useRef(false);

  const autoBitrateRef = useRef<{ maxBitrateBps: number; scaleDownBy: number }>({
    maxBitrateBps: 6_000_000,
    scaleDownBy: 1,
  });
  const prevPacketsLostRef = useRef<Map<string, { lost: number; sent: number }>>(new Map());

  isChatOpenRef.current = isChatOpen;
  qualityRef.current = quality;

  useEffect(() => {
    if (isChatOpen) {
      setUnreadCount(0);
    }
  }, [isChatOpen]);

  const updateLocalCamStream = useCallback((stream: MediaStream | null) => {
    localCamStreamRef.current = stream;
    setLocalCamStream(stream);
    setStreamRevision((r) => r + 1);
  }, []);

  const updateLocalCinemaStream = useCallback((stream: MediaStream | null) => {
    localCinemaStreamRef.current = stream;
    setLocalCinemaStream(stream);
    setStreamRevision((r) => r + 1);
  }, []);

  const updateMyParticipantDoc = useCallback(
    async (
      updates: Partial<
        Pick<
          Participant,
          'micOn' | 'camOn' | 'isPresenting' | 'camStreamId' | 'cinemaStreamId' | 'isHost'
        >
      >
    ) => {
      try {
        await updateDoc(doc(db, 'rooms', roomId, 'participants', participantId), updates);
      } catch (err) {
        console.error('[Zarko Studio Participant Update Error]', err);
      }
    },
    [roomId, participantId]
  );

  // Separate remote camera/voice streams from remote screen-share/movie stream cleanly
  const reclassifyRemoteStreams = useCallback(
    (latestRoomState: RoomState | null) => {
      if (!latestRoomState) return;
      const nextCamStreams: Record<string, MediaStream> = {};
      let nextCinema: MediaStream | null = null;
      const presenterId = latestRoomState.mediaSource.presenterId;
      const isPresentingMedia =
        latestRoomState.mediaSource.type === 'webrtc-screen' ||
        latestRoomState.mediaSource.type === 'webrtc-file';

      for (const participant of latestRoomState.participants) {
        if (participant.id === participantId) continue;
        const peer = peersRef.current.get(participant.id);
        if (!peer) continue;

        const camTracks: MediaStreamTrack[] = [];
        const isThisPresenter =
          (isPresentingMedia && participant.id === presenterId) ||
          Boolean(participant.isPresenting && participant.cinemaStreamId);

        for (const [streamId, stream] of peer.rawStreams.entries()) {
          const liveTracks = stream.getTracks().filter((t) => t.readyState === 'live');
          if (liveTracks.length === 0) continue;

          const matchesCinemaId =
            Boolean(participant.cinemaStreamId) && streamId === participant.cinemaStreamId;

          if (isThisPresenter && matchesCinemaId) {
            nextCinema = stream;
          } else {
            for (const track of liveTracks) {
              if (!camTracks.some((t) => t.id === track.id)) {
                camTracks.push(track);
              }
            }
          }
        }

        // Fallback: if presenter is active, no exact cinemaStreamId matched yet,
        // and peer has a second stream (or a non-camStreamId stream with video), route it to main stage
        if (!nextCinema && isThisPresenter && participant.cinemaStreamId) {
          for (const [streamId, stream] of peer.rawStreams.entries()) {
            const liveTracks = stream.getTracks().filter((t) => t.readyState === 'live');
            if (
              liveTracks.length > 0 &&
              streamId !== participant.camStreamId &&
              liveTracks.some((t) => t.kind === 'video')
            ) {
              nextCinema = stream;
              break;
            }
          }
        }

        if (camTracks.length > 0) {
          const exactCam =
            participant.camStreamId && peer.rawStreams.get(participant.camStreamId);
          if (
            exactCam &&
            camTracks.every((t) => exactCam.getTracks().some((et) => et.id === t.id))
          ) {
            nextCamStreams[participant.id] = exactCam;
          } else {
            nextCamStreams[participant.id] = new MediaStream(camTracks);
          }
        }
      }

      setRemoteCamStreams(nextCamStreams);
      setRemoteCinemaStream(nextCinema);
      setStreamRevision((r) => r + 1);
    },
    [participantId]
  );

  // Re-run stream classification whenever React commits a roomState update
  useEffect(() => {
    if (roomState) {
      reclassifyRemoteStreams(roomState);
    }
  }, [roomState, reclassifyRemoteStreams]);

  const sendOfferToFirestore = useCallback(
    async (entry: PeerEntry, forceIceRestart = false) => {
      if (entry.pc.signalingState === 'closed') return;
      if (entry.makingOffer || (entry.pc.signalingState !== 'stable' && !forceIceRestart)) {
        entry.pendingNegotiation = true;
        return;
      }

      const callDocRef = doc(db, 'rooms', roomId, 'calls', entry.callId);

      try {
        entry.makingOffer = true;
        entry.pendingNegotiation = false;

        const offerDesc = await entry.pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
          iceRestart: forceIceRestart,
        });
        if (entry.pc.signalingState !== 'stable' && !forceIceRestart) {
          entry.pendingNegotiation = true;
          return;
        }
        await entry.pc.setLocalDescription(offerDesc);
        if (!entry.pc.localDescription) return;

        const nextSeq = entry.localSeq + 1;
        entry.localSeq = nextSeq;

        console.log(
          `[WebRTC Signaling] Sending offer (seq=${nextSeq}, callId=${entry.callId}, iceRestart=${forceIceRestart})`
        );

        await setDoc(
          callDocRef,
          {
            participants: entry.callId.split('_'),
            updatedAt: serverTimestamp(),
            offers: {
              [participantId]: {
                type: 'offer',
                sdp: entry.pc.localDescription.sdp,
                fromId: participantId,
                seq: nextSeq,
              } satisfies SignalingSDP,
            },
          },
          { merge: true }
        );
      } catch (err) {
        console.error('[Zarko Studio WebRTC Offer Error]', err);
      } finally {
        entry.makingOffer = false;
      }
    },
    [roomId, participantId]
  );

  const applyPendingQualityToCinemaSenders = useCallback((entry: PeerEntry) => {
    if (entry.pc.signalingState !== 'stable') return;
    for (const sender of entry.cinemaSenders) {
      if (sender.track?.kind === 'video') {
        applyCinemaSenderQuality(
          sender,
          qualityRef.current,
          qualityRef.current === 'auto' ? autoBitrateRef.current : undefined
        );
      }
    }
  }, []);

  // Add/remove ALL local audio and video tracks (mic, camera, screen share / file stream)
  const syncLocalTracksToPeer = useCallback((entry: PeerEntry) => {
    const camStream = localCamStreamRef.current;
    const cinemaStream = localCinemaStreamRef.current;
    let changed = false;

    const desiredCamTracks = camStream ? camStream.getTracks() : [];
    for (const sender of [...entry.camSenders]) {
      if (!sender.track || !desiredCamTracks.includes(sender.track)) {
        try {
          entry.pc.removeTrack(sender);
          changed = true;
        } catch {
          // ignore if closed
        }
        entry.camSenders = entry.camSenders.filter((s) => s !== sender);
      }
    }
    if (camStream) {
      for (const track of desiredCamTracks) {
        const alreadyAdded = entry.camSenders.some((s) => s.track === track);
        if (!alreadyAdded) {
          const sender = entry.pc.addTrack(track, camStream);
          entry.camSenders.push(sender);
          changed = true;
          console.log(`[WebRTC Track] Added local cam/mic ${track.kind} track to peer`);
        }
      }
    }

    const desiredCinemaTracks = cinemaStream ? cinemaStream.getTracks() : [];
    for (const sender of [...entry.cinemaSenders]) {
      if (!sender.track || !desiredCinemaTracks.includes(sender.track)) {
        try {
          entry.pc.removeTrack(sender);
          changed = true;
        } catch {
          // ignore if closed
        }
        entry.cinemaSenders = entry.cinemaSenders.filter((s) => s !== sender);
      }
    }
    if (cinemaStream) {
      for (const track of desiredCinemaTracks) {
        const alreadyAdded = entry.cinemaSenders.some((s) => s.track === track);
        if (!alreadyAdded) {
          const sender = entry.pc.addTrack(track, cinemaStream);
          entry.cinemaSenders.push(sender);
          changed = true;
          console.log(`[WebRTC Track] Added local screen/movie ${track.kind} track to peer`);
        }
      }
    }

    if (changed && !entry.isInitialCaller && !entry.hasCompletedInitialHandshake) {
      entry.pendingNegotiation = true;
    }
  }, []);

  const syncAllPeersTracks = useCallback(() => {
    for (const entry of peersRef.current.values()) {
      syncLocalTracksToPeer(entry);
    }
  }, [syncLocalTracksToPeer]);

  const closePeerConnection = useCallback(
    (peerId: string) => {
      const entry = peersRef.current.get(peerId);
      if (!entry) return;
      entry.unsubscribers.forEach((unsub) => {
        try {
          unsub();
        } catch {
          // ignore
        }
      });
      try {
        entry.pc.close();
      } catch {
        // ignore
      }
      peersRef.current.delete(peerId);
      reclassifyRemoteStreams(roomStateRef.current);
    },
    [reclassifyRemoteStreams]
  );

  const createPeerConnection = useCallback(
    (peerId: string): PeerEntry => {
      const existing = peersRef.current.get(peerId);
      if (existing) return existing;

      const callId = [participantId, peerId].sort().join('_');
      const isInitialCaller = participantId.localeCompare(peerId) < 0;

      const pc = new RTCPeerConnection({
        iceServers: ICE_SERVERS,
        iceCandidatePoolSize: 4,
      });

      const entry: PeerEntry = {
        pc,
        callId,
        isInitialCaller,
        makingOffer: false,
        pendingNegotiation: false,
        hasCompletedInitialHandshake: false,
        localSeq: 0,
        lastHandledOfferSeq: 0,
        lastHandledAnswerSeq: 0,
        pendingCandidates: [],
        camSenders: [],
        cinemaSenders: [],
        rawStreams: new Map(),
        unsubscribers: [],
        signalQueue: Promise.resolve(),
      };

      peersRef.current.set(peerId, entry);

      const callDocRef = doc(db, 'rooms', roomId, 'calls', callId);
      const offerCandidatesRef = collection(db, 'rooms', roomId, 'calls', callId, 'offerCandidates');
      const answerCandidatesRef = collection(db, 'rooms', roomId, 'calls', callId, 'answerCandidates');

      pc.onicecandidate = (event) => {
        if (!event.candidate) {
          console.log(`[WebRTC ICE] Finished gathering local candidates for peer ${peerId}`);
          return;
        }
        const targetCol = isInitialCaller ? offerCandidatesRef : answerCandidatesRef;
        console.log(
          `[WebRTC ICE] Sending local candidate (${event.candidate.type || 'host'}) to ${
            isInitialCaller ? 'offerCandidates' : 'answerCandidates'
          } for peer ${peerId}`
        );
        addDoc(targetCol, {
          ...event.candidate.toJSON(),
          fromId: participantId,
        }).catch((err) => {
          console.error('[Zarko Studio ICE Candidate Write Error]', err);
        });
      };

      pc.onicegatheringstatechange = () => {
        console.log(`[WebRTC ICE Gathering] peer=${peerId} state=${pc.iceGatheringState}`);
      };

      pc.onsignalingstatechange = () => {
        console.log(`[WebRTC Signaling] peer=${peerId} state=${pc.signalingState}`);
        if (pc.signalingState === 'stable') {
          applyPendingQualityToCinemaSenders(entry);
          if (entry.pendingNegotiation && !entry.makingOffer) {
            sendOfferToFirestore(entry);
          }
        }
      };

      pc.onnegotiationneeded = async () => {
        console.log(
          `[WebRTC Negotiation] onnegotiationneeded peer=${peerId} isInitialCaller=${isInitialCaller} handshakeDone=${entry.hasCompletedInitialHandshake}`
        );
        if (!isInitialCaller && !entry.hasCompletedInitialHandshake) {
          entry.pendingNegotiation = true;
          return;
        }
        await sendOfferToFirestore(entry);
      };

      pc.ontrack = (event) => {
        const stream = event.streams[0] || new MediaStream([event.track]);
        console.log(
          `[WebRTC Track] Remote track received from peer=${peerId} kind=${event.track.kind} trackId=${event.track.id} streamId=${stream.id}`
        );
        entry.rawStreams.set(stream.id, stream);

        event.track.onunmute = () => {
          console.log(`[WebRTC Track] Remote track unmuted peer=${peerId} kind=${event.track.kind}`);
          reclassifyRemoteStreams(roomStateRef.current);
        };

        event.track.onended = () => {
          console.log(`[WebRTC Track] Remote track ended peer=${peerId} kind=${event.track.kind}`);
          const remainingLive = stream.getTracks().some((t) => t.readyState === 'live');
          if (!remainingLive) {
            entry.rawStreams.delete(stream.id);
          }
          reclassifyRemoteStreams(roomStateRef.current);
        };

        stream.onremovetrack = () => {
          if (stream.getTracks().length === 0) {
            entry.rawStreams.delete(stream.id);
          }
          reclassifyRemoteStreams(roomStateRef.current);
        };

        reclassifyRemoteStreams(roomStateRef.current);
      };

      pc.onconnectionstatechange = () => {
        console.log(`[WebRTC Connection State] peer=${peerId} connectionState=${pc.connectionState}`);
        if (pc.connectionState === 'connected') {
          const receivers = pc.getReceivers();
          const hasRemoteAudioTrack = receivers.some(
            (r) => r.track && r.track.kind === 'audio' && r.track.readyState === 'live'
          );
          if (!hasRemoteAudioTrack) {
            console.error(
              `[Zarko Studio Audio Error] Connected to peer ${peerId}, but no live remote audio track was received.`
            );
          }
        } else if (pc.connectionState === 'failed') {
          console.error(`[WebRTC Connection State] Peer ${peerId} connection failed.`);
        }
      };

      pc.oniceconnectionstatechange = () => {
        console.log(`[WebRTC ICE State] peer=${peerId} iceConnectionState=${pc.iceConnectionState}`);
        if (pc.iceConnectionState === 'failed') {
          console.error(`[WebRTC ICE State] ICE failed for peer=${peerId}, attempting ICE restart`);
          if (isInitialCaller || entry.hasCompletedInitialHandshake) {
            sendOfferToFirestore(entry, true);
          }
        }
      };

      const unsubCallDoc = onSnapshot(
        callDocRef,
        (snapshot) => {
          const data = snapshot.data();
          if (!data || pc.signalingState === 'closed') return;

          entry.signalQueue = entry.signalQueue
            .then(async () => {
              if (pc.signalingState === 'closed') return;

              const offersMap = (data.offers || {}) as Record<string, SignalingSDP | undefined>;
              const offer = offersMap[peerId];
              if (
                offer &&
                offer.fromId === peerId &&
                offer.seq > entry.lastHandledOfferSeq
              ) {
                const offerCollision = entry.makingOffer || pc.signalingState !== 'stable';
                if (offerCollision && !isInitialCaller) {
                  console.warn(`[WebRTC Signaling] Ignoring colliding offer seq=${offer.seq} from ${peerId} (impolite)`);
                } else {
                  if (offerCollision && isInitialCaller) {
                    console.log(`[WebRTC Signaling] Rolling back local offer for ${peerId} (polite)`);
                    try {
                      await pc.setLocalDescription({ type: 'rollback' });
                    } catch {
                      // ignore rollback failure
                    }
                  }

                  entry.lastHandledOfferSeq = offer.seq;
                  console.log(
                    `[WebRTC Signaling] Received offer seq=${offer.seq} from peer=${peerId}, creating answer...`
                  );
                  try {
                    await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
                    for (const candidate of entry.pendingCandidates) {
                      try {
                        await pc.addIceCandidate(new RTCIceCandidate(candidate));
                        console.log(`[WebRTC ICE] Flushed buffered remote candidate for peer=${peerId}`);
                      } catch (iceErr) {
                        console.error('[Zarko Studio Buffered ICE Error]', iceErr);
                      }
                    }
                    entry.pendingCandidates = [];

                    const answerDesc = await pc.createAnswer();
                    await pc.setLocalDescription(answerDesc);
                    entry.hasCompletedInitialHandshake = true;

                    if (pc.localDescription) {
                      await setDoc(
                        callDocRef,
                        {
                          updatedAt: serverTimestamp(),
                          answers: {
                            [participantId]: {
                              type: 'answer',
                              sdp: pc.localDescription.sdp,
                              fromId: participantId,
                              seq: offer.seq,
                            } satisfies SignalingSDP,
                          },
                        },
                        { merge: true }
                      );
                      console.log(
                        `[WebRTC Signaling] Sent answer seq=${offer.seq} to peer=${peerId}`
                      );
                    }

                    applyPendingQualityToCinemaSenders(entry);
                    if (entry.pendingNegotiation) {
                      sendOfferToFirestore(entry);
                    }
                  } catch (err) {
                    console.error('[Zarko Studio WebRTC Answer Error]', err);
                  }
                }
              }

              const answersMap = (data.answers || {}) as Record<string, SignalingSDP | undefined>;
              const answer = answersMap[peerId];
              if (
                answer &&
                answer.fromId === peerId &&
                answer.seq > entry.lastHandledAnswerSeq &&
                answer.seq === entry.localSeq
              ) {
                entry.lastHandledAnswerSeq = answer.seq;
                console.log(
                  `[WebRTC Signaling] Received answer seq=${answer.seq} from peer=${peerId}`
                );
                try {
                  await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
                  for (const candidate of entry.pendingCandidates) {
                    try {
                      await pc.addIceCandidate(new RTCIceCandidate(candidate));
                      console.log(`[WebRTC ICE] Flushed buffered remote candidate for peer=${peerId}`);
                    } catch (iceErr) {
                      console.error('[Zarko Studio Buffered ICE Error]', iceErr);
                    }
                  }
                  entry.pendingCandidates = [];
                  entry.hasCompletedInitialHandshake = true;

                  applyPendingQualityToCinemaSenders(entry);
                  if (entry.pendingNegotiation) {
                    sendOfferToFirestore(entry);
                  }
                } catch (err) {
                  console.error('[Zarko Studio WebRTC Set Remote Answer Error]', err);
                }
              }
            })
            .catch((err) => {
              console.error('[Zarko Studio Signal Queue Error]', err);
            });
        },
        (err) => {
          console.error('[Zarko Studio Call Doc Listener Error]', err);
        }
      );

      const remoteCandidatesCol = isInitialCaller ? answerCandidatesRef : offerCandidatesRef;
      const unsubCandidates = onSnapshot(
        remoteCandidatesCol,
        (snapshot) => {
          snapshot.docChanges().forEach((change) => {
            if (change.type !== 'added') return;
            const cData = change.doc.data();
            if (!cData || cData.fromId === participantId) return;

            const candidateInit: RTCIceCandidateInit = {
              candidate: cData.candidate,
              sdpMid: cData.sdpMid ?? null,
              sdpMLineIndex: cData.sdpMLineIndex ?? null,
              usernameFragment: cData.usernameFragment ?? null,
            };

            if (pc.remoteDescription && pc.remoteDescription.type) {
              pc.addIceCandidate(new RTCIceCandidate(candidateInit))
                .then(() => {
                  console.log(`[WebRTC ICE] Added remote ICE candidate from peer=${peerId}`);
                })
                .catch((err) => {
                  console.error(`[WebRTC ICE] Failed adding remote candidate from peer=${peerId}:`, err);
                });
            } else {
              console.log(`[WebRTC ICE] Buffered remote ICE candidate from peer=${peerId} (awaiting remoteDescription)`);
              entry.pendingCandidates.push(candidateInit);
            }
          });
        },
        (err) => {
          console.error('[Zarko Studio ICE Candidate Listener Error]', err);
        }
      );

      entry.unsubscribers.push(unsubCallDoc, unsubCandidates);
      syncLocalTracksToPeer(entry);

      if (isInitialCaller) {
        setTimeout(() => {
          if (
            peersRef.current.get(peerId) === entry &&
            entry.localSeq === 0 &&
            !entry.makingOffer &&
            pc.signalingState !== 'closed'
          ) {
            sendOfferToFirestore(entry);
          }
        }, 80);
      }

      return entry;
    },
    [
      participantId,
      roomId,
      applyPendingQualityToCinemaSenders,
      reclassifyRemoteStreams,
      sendOfferToFirestore,
      syncLocalTracksToPeer,
    ]
  );

  // Initialize local mic/camera (audio: true), join room in Firestore, and subscribe to real-time updates
  useEffect(() => {
    let cancelled = false;
    cleanedUpRef.current = false;
    seenMessageIdsRef.current.clear();
    initialMessagesLoadedRef.current = false;

    const unsubscribers: Unsubscribe[] = [];
    const participantDocRef = doc(db, 'rooms', roomId, 'participants', participantId);
    const roomDocRef = doc(db, 'rooms', roomId);

    const removeParticipantBestEffort = () => {
      deleteDoc(participantDocRef).catch((err) => {
        console.error('[Zarko Studio Participant Cleanup Error]', err);
      });
    };

    const cleanupAll = () => {
      if (cleanedUpRef.current) return;
      cleanedUpRef.current = true;
      unsubscribers.forEach((u) => {
        try {
          u();
        } catch {
          // ignore
        }
      });
      for (const peerId of Array.from(peersRef.current.keys())) {
        closePeerConnection(peerId);
      }
      localCamStreamRef.current?.getTracks().forEach((t) => t.stop());
      localCinemaStreamRef.current?.getTracks().forEach((t) => t.stop());
      localCamStreamRef.current = null;
      localCinemaStreamRef.current = null;
      removeParticipantBestEffort();
    };

    const handleBeforeUnload = () => {
      removeParticipantBestEffort();
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handleBeforeUnload);

    const init = async () => {
      let roomSnap;
      try {
        roomSnap = await getDoc(roomDocRef);
      } catch (err) {
        if (!cancelled) {
          setJoinError(formatFirebaseError(err, 'Unable to connect to the room.'));
        }
        return;
      }

      if (cancelled) return;
      if (!roomSnap.exists() || roomSnap.data()?.active === false) {
        setJoinError('Room not found.');
        return;
      }

      const initialRoomData = roomSnap.data();

      let stream: MediaStream | null = null;
      if (initialMicOn || initialCamOn) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: initialMicOn ? true : false,
            video: initialCamOn
              ? {
                  width: { ideal: 640 },
                  height: { ideal: 360 },
                  frameRate: { ideal: 30 },
                }
              : false,
          });
        } catch (firstErr) {
          if (initialMicOn) {
            try {
              stream = await navigator.mediaDevices.getUserMedia({
                audio: true,
                video: false,
              });
              setCamOn(false);
              if (initialCamOn) {
                setMediaNotice(formatMediaPermissionError(firstErr, 'Camera'));
              }
            } catch (audioErr) {
              setMicOn(false);
              setCamOn(false);
              setMediaNotice(formatMediaPermissionError(audioErr, 'Microphone/Camera'));
            }
          } else {
            setCamOn(false);
            setMediaNotice(formatMediaPermissionError(firstErr, 'Camera'));
          }
        }
      }

      if (cancelled) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }

      if (stream) {
        if (initialMicOn && stream.getAudioTracks().length === 0) {
          console.error('[Zarko Studio Audio Error] getUserMedia succeeded without any audio track.');
        }
        updateLocalCamStream(stream);
      }

      const hasLiveAudio = Boolean(stream?.getAudioTracks().some((t) => t.enabled));
      const hasLiveVideo = Boolean(stream?.getVideoTracks().some((t) => t.enabled));
      const amHost = initialRoomData.hostId === participantId;

      const initialPlayback: PlaybackState = initialRoomData.playback || {
        isPlaying: false,
        position: 0,
        playbackRate: 1,
        updatedAt: Date.now(),
      };
      const initialMediaSource: MediaSource = initialRoomData.mediaSource || { type: 'none' };

      const seedState: RoomState = {
        roomId,
        hostId: typeof initialRoomData.hostId === 'string' ? initialRoomData.hostId : participantId,
        guestsCanControl: Boolean(initialRoomData.guestsCanControl),
        participants: [],
        mediaSource: initialMediaSource,
        playback: initialPlayback,
        messages: [],
        serverTime: Date.now(),
      };
      roomStateRef.current = seedState;
      setRoomState(seedState);

      try {
        await setDoc(participantDocRef, {
          id: participantId,
          name: displayName.trim().slice(0, 32) || 'Guest',
          isHost: amHost,
          micOn: hasLiveAudio,
          camOn: hasLiveVideo,
          isPresenting: false,
          camStreamId: stream?.id || null,
          cinemaStreamId: null,
          joinedAt: Date.now(),
        } satisfies Participant);
      } catch (err) {
        if (!cancelled) {
          setJoinError(formatFirebaseError(err, 'Unable to join this room.'));
        }
        return;
      }

      if (cancelled) {
        removeParticipantBestEffort();
        return;
      }

      const unsubRoom = onSnapshot(
        roomDocRef,
        (snap) => {
          if (!snap.exists() || snap.data()?.active === false) {
            setJoinError('Room not found.');
            return;
          }
          const data = snap.data();
          const base = roomStateRef.current || seedState;
          const next: RoomState = {
            ...base,
            hostId: typeof data.hostId === 'string' ? data.hostId : base.hostId,
            guestsCanControl: Boolean(data.guestsCanControl),
            mediaSource: (data.mediaSource as MediaSource) || { type: 'none' },
            playback: (data.playback as PlaybackState) || base.playback,
            serverTime: Date.now(),
          };
          roomStateRef.current = next;
          setRoomState(next);
          reclassifyRemoteStreams(next);
        },
        (err) => {
          setJoinError(formatFirebaseError(err, 'Lost connection to room.'));
        }
      );

      const participantsQuery = query(
        collection(db, 'rooms', roomId, 'participants'),
        orderBy('joinedAt', 'asc')
      );
      const unsubParticipants = onSnapshot(
        participantsQuery,
        (snap) => {
          const nextParticipants: Participant[] = snap.docs.map((d) => {
            const p = d.data() as Participant;
            return { ...p, id: d.id };
          });

          const base = roomStateRef.current || seedState;
          let nextHostId = base.hostId;
          if (
            nextParticipants.length > 0 &&
            !nextParticipants.some((p) => p.id === nextHostId)
          ) {
            const promoted = nextParticipants[0];
            nextHostId = promoted.id;
            if (promoted.id === participantId) {
              updateDoc(roomDocRef, { hostId: participantId }).catch(() => {});
              updateDoc(participantDocRef, { isHost: true }).catch(() => {});
            }
          }

          const normalizedParticipants = nextParticipants.map((p) => ({
            ...p,
            isHost: p.id === nextHostId,
          }));

          const next: RoomState = {
            ...base,
            hostId: nextHostId,
            participants: normalizedParticipants,
          };
          roomStateRef.current = next;
          setRoomState(next);

          const activeIds = new Set(nextParticipants.map((p) => p.id));
          for (const p of nextParticipants) {
            if (p.id !== participantId && !peersRef.current.has(p.id)) {
              createPeerConnection(p.id);
            }
          }
          for (const existingPeerId of Array.from(peersRef.current.keys())) {
            if (!activeIds.has(existingPeerId)) {
              closePeerConnection(existingPeerId);
            }
          }
          reclassifyRemoteStreams(next);
        },
        (err) => {
          console.error('[Zarko Studio Participants Listener Error]', err);
        }
      );

      const messagesQuery = query(
        collection(db, 'rooms', roomId, 'messages'),
        orderBy('timestamp', 'asc'),
        limitToLast(150)
      );
      const unsubMessages = onSnapshot(
        messagesQuery,
        (snap) => {
          const nextMessages: ChatMessage[] = snap.docs.map((d) => {
            const m = d.data() as Omit<ChatMessage, 'id'>;
            return {
              id: d.id,
              senderId: m.senderId,
              senderName: m.senderName,
              text: m.text,
              timestamp: typeof m.timestamp === 'number' ? m.timestamp : Date.now(),
            };
          });

          if (!initialMessagesLoadedRef.current) {
            nextMessages.forEach((m) => seenMessageIdsRef.current.add(m.id));
            initialMessagesLoadedRef.current = true;
          } else {
            let newUnread = 0;
            for (const m of nextMessages) {
              if (!seenMessageIdsRef.current.has(m.id)) {
                seenMessageIdsRef.current.add(m.id);
                if (!isChatOpenRef.current && m.senderId !== participantId) {
                  newUnread += 1;
                }
              }
            }
            if (newUnread > 0) {
              setUnreadCount((c) => c + newUnread);
            }
          }

          const base = roomStateRef.current || seedState;
          const next: RoomState = { ...base, messages: nextMessages };
          roomStateRef.current = next;
          setRoomState(next);
        },
        (err) => {
          console.error('[Zarko Studio Messages Listener Error]', err);
        }
      );

      unsubscribers.push(unsubRoom, unsubParticipants, unsubMessages);
    };

    init();

    return () => {
      cancelled = true;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handleBeforeUnload);
      cleanupAll();
    };
  }, [
    roomId,
    displayName,
    participantId,
    initialMicOn,
    initialCamOn,
    createPeerConnection,
    closePeerConnection,
    reclassifyRemoteStreams,
    updateLocalCamStream,
  ]);

  // Adaptive quality monitor when quality === 'auto' and presenting cinema stream
  useEffect(() => {
    if (quality !== 'auto' || !localCinemaStream) return;

    const timer = setInterval(async () => {
      let worstLossRatio = 0;
      let maxRtt = 0;

      for (const [peerId, peer] of peersRef.current.entries()) {
        for (const sender of peer.cinemaSenders) {
          if (!sender.track || sender.track.kind !== 'video') continue;
          try {
            const stats = await sender.getStats();
            stats.forEach((report) => {
              if (report.type === 'outbound-rtp' && report.kind === 'video') {
                const sent = Number(report.packetsSent || 0);
                const prev = prevPacketsLostRef.current.get(peerId) || { lost: 0, sent: 0 };
                prevPacketsLostRef.current.set(peerId, { lost: prev.lost, sent });
              }
              if (report.type === 'remote-inbound-rtp' && report.kind === 'video') {
                const totalLost = Number(report.packetsLost || 0);
                const rtt = Number(report.roundTripTime || 0);
                if (rtt > maxRtt) maxRtt = rtt;
                const prev = prevPacketsLostRef.current.get(peerId);
                if (prev && prev.sent > 0) {
                  const deltaLost = Math.max(0, totalLost - prev.lost);
                  const lossRatio = deltaLost / Math.max(1, prev.sent);
                  if (lossRatio > worstLossRatio) worstLossRatio = lossRatio;
                  prevPacketsLostRef.current.set(peerId, { lost: totalLost, sent: prev.sent });
                }
              }
            });
          } catch {
            // ignore stats read error
          }
        }
      }

      const current = autoBitrateRef.current;
      let nextBitrate = current.maxBitrateBps;
      let nextScale = current.scaleDownBy;

      if (worstLossRatio > 0.04 || maxRtt > 0.35) {
        nextBitrate = Math.max(1_800_000, Math.round(current.maxBitrateBps * 0.7));
        nextScale = nextBitrate < 3_000_000 ? 1.5 : 1;
      } else if (worstLossRatio < 0.01 && maxRtt < 0.15) {
        nextBitrate = Math.min(10_000_000, Math.round(current.maxBitrateBps * 1.2));
        nextScale = 1;
      }

      if (nextBitrate !== current.maxBitrateBps || nextScale !== current.scaleDownBy) {
        autoBitrateRef.current = { maxBitrateBps: nextBitrate, scaleDownBy: nextScale };
        for (const peer of peersRef.current.values()) {
          if (peer.pc.signalingState !== 'stable') continue;
          for (const sender of peer.cinemaSenders) {
            if (sender.track?.kind === 'video') {
              applyCinemaSenderQuality(sender, 'auto', autoBitrateRef.current);
            }
          }
        }
      }
    }, 4000);

    return () => clearInterval(timer);
  }, [quality, localCinemaStream]);

  // Toggle Microphone — keeps stream.id stable so SDP MSIDs always match
  const toggleMic = useCallback(async () => {
    setMediaNotice(null);
    let stream = localCamStreamRef.current;

    if (!micOn) {
      if (stream && stream.getAudioTracks().length > 0) {
        stream.getAudioTracks().forEach((t) => {
          t.enabled = true;
        });
        updateLocalCamStream(stream);
      } else {
        try {
          const audioStream = await navigator.mediaDevices.getUserMedia({
            audio: true,
          });
          const audioTrack = audioStream.getAudioTracks()[0];
          if (audioTrack) {
            if (!stream) {
              stream = new MediaStream([audioTrack]);
            } else {
              stream.addTrack(audioTrack);
            }
            updateLocalCamStream(stream);
            syncAllPeersTracks();
          } else {
            console.error('[Zarko Studio Audio Error] Microphone stream has no audio track.');
          }
        } catch (err) {
          setMediaNotice(formatMediaPermissionError(err, 'Microphone'));
          return;
        }
      }
      setMicOn(true);
      await updateMyParticipantDoc({
        micOn: true,
        camStreamId: localCamStreamRef.current?.id || null,
      });
    } else {
      stream?.getAudioTracks().forEach((t) => {
        t.enabled = false;
      });
      if (stream) updateLocalCamStream(stream);
      setMicOn(false);
      await updateMyParticipantDoc({ micOn: false });
    }
  }, [micOn, syncAllPeersTracks, updateLocalCamStream, updateMyParticipantDoc]);

  // Toggle Camera — keeps stream.id stable and triggers renegotiation via addTrack/removeTrack
  const toggleCam = useCallback(async () => {
    setMediaNotice(null);
    let stream = localCamStreamRef.current;

    if (!camOn) {
      try {
        const videoStream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 640 },
            height: { ideal: 360 },
            frameRate: { ideal: 30 },
          },
        });
        const videoTrack = videoStream.getVideoTracks()[0];
        if (videoTrack) {
          if (!stream) {
            stream = new MediaStream([videoTrack]);
          } else {
            stream.getVideoTracks().forEach((t) => {
              t.stop();
              stream?.removeTrack(t);
            });
            stream.addTrack(videoTrack);
          }
          updateLocalCamStream(stream);
          syncAllPeersTracks();
          setCamOn(true);
          await updateMyParticipantDoc({
            camOn: true,
            camStreamId: stream.id,
          });
        }
      } catch (err) {
        setMediaNotice(formatMediaPermissionError(err, 'Camera'));
      }
    } else {
      if (stream) {
        stream.getVideoTracks().forEach((t) => {
          t.stop();
          stream?.removeTrack(t);
        });
        const remaining = stream.getTracks();
        const nextStream = remaining.length > 0 ? stream : null;
        updateLocalCamStream(nextStream);
        syncAllPeersTracks();
      }
      setCamOn(false);
      await updateMyParticipantDoc({
        camOn: false,
        camStreamId: localCamStreamRef.current?.id || null,
      });
    }
  }, [camOn, syncAllPeersTracks, updateLocalCamStream, updateMyParticipantDoc]);

  const setQuality = useCallback((nextQuality: QualityPreset) => {
    setQualityState(nextQuality);
    qualityRef.current = nextQuality;
    for (const peer of peersRef.current.values()) {
      if (peer.pc.signalingState !== 'stable') continue;
      for (const sender of peer.cinemaSenders) {
        if (sender.track?.kind === 'video') {
          applyCinemaSenderQuality(
            sender,
            nextQuality,
            nextQuality === 'auto' ? autoBitrateRef.current : undefined
          );
        }
      }
    }
  }, []);

  const setMediaSource = useCallback(
    async (source: MediaSource) => {
      if (source.type !== 'webrtc-file' && source.type !== 'webrtc-screen') {
        if (localCinemaStreamRef.current) {
          if (roomStateRef.current?.mediaSource.type === 'webrtc-screen') {
            localCinemaStreamRef.current.getTracks().forEach((t) => t.stop());
          }
          updateLocalCinemaStream(null);
          syncAllPeersTracks();
          await updateMyParticipantDoc({ cinemaStreamId: null, isPresenting: false });
        }
      }

      const isPresentingSource =
        source.type === 'webrtc-file' || source.type === 'webrtc-screen';
      const cleanSource: MediaSource = {
        type: source.type,
        ...(source.url ? { url: source.url.trim().slice(0, 2048) } : {}),
        ...(source.videoId ? { videoId: source.videoId.trim().slice(0, 64) } : {}),
        ...(source.title ? { title: source.title.trim().slice(0, 120) } : {}),
        ...(isPresentingSource
          ? { presenterId: participantId, presenterName: displayName }
          : {}),
      };

      try {
        await updateDoc(doc(db, 'rooms', roomId), {
          mediaSource: cleanSource,
          playback: {
            isPlaying: isPresentingSource,
            position: 0,
            playbackRate: 1,
            updatedAt: Date.now(),
          },
        });
      } catch (err) {
        setMediaNotice(formatFirebaseError(err, 'Could not update video source.'));
      }
    },
    [displayName, participantId, roomId, syncAllPeersTracks, updateLocalCinemaStream, updateMyParticipantDoc]
  );

  const stopCinemaStream = useCallback(
    async (clearRoomSource = true) => {
      const current = localCinemaStreamRef.current;
      if (current) {
        if (roomStateRef.current?.mediaSource.type === 'webrtc-screen') {
          current.getTracks().forEach((t) => t.stop());
        }
        updateLocalCinemaStream(null);
        syncAllPeersTracks();
        await updateMyParticipantDoc({ cinemaStreamId: null, isPresenting: false });
      }
      if (clearRoomSource) {
        await setMediaSource({ type: 'none' });
      }
    },
    [setMediaSource, syncAllPeersTracks, updateLocalCinemaStream, updateMyParticipantDoc]
  );

  const startScreenShare = useCallback(async () => {
    setMediaNotice(null);
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setMediaNotice('Screen sharing is not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia(
        getDisplayMediaConstraints(qualityRef.current)
      );

      if (stream.getAudioTracks().length === 0) {
        console.error(
          '[Zarko Studio Screen Audio Error] getDisplayMedia returned no audio track. Share a browser tab with "Share tab audio" enabled.'
        );
        setMediaNotice(
          'Screen shared without audio. To stream movie sound, share a browser tab and enable "Share tab audio".'
        );
      }

      if (localCinemaStreamRef.current) {
        localCinemaStreamRef.current.getTracks().forEach((t) => t.stop());
      }

      updateLocalCinemaStream(stream);
      syncAllPeersTracks();

      await updateMyParticipantDoc({
        cinemaStreamId: stream.id,
        isPresenting: true,
      });

      await setMediaSource({
        type: 'webrtc-screen',
        title: 'Shared Screen',
      });

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          stopCinemaStream(true);
        };
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setMediaNotice(formatMediaPermissionError(err, 'Screen sharing'));
      }
    }
  }, [setMediaSource, stopCinemaStream, syncAllPeersTracks, updateLocalCinemaStream, updateMyParticipantDoc]);

  const startLocalFileBroadcast = useCallback(
    async (fileName: string, capturedStream: MediaStream) => {
      setMediaNotice(null);
      if (
        localCinemaStreamRef.current &&
        roomStateRef.current?.mediaSource.type === 'webrtc-screen'
      ) {
        localCinemaStreamRef.current.getTracks().forEach((t) => t.stop());
      }

      if (capturedStream.getAudioTracks().length === 0) {
        console.error(
          '[Zarko Studio File Audio Error] Local video captureStream has no audio track yet.'
        );
      }

      // Listen for tracks arriving slightly after captureStream() starts playing
      capturedStream.addEventListener('addtrack', () => {
        if (localCinemaStreamRef.current === capturedStream) {
          syncAllPeersTracks();
        }
      });

      updateLocalCinemaStream(capturedStream);
      syncAllPeersTracks();

      await updateMyParticipantDoc({
        cinemaStreamId: capturedStream.id,
        isPresenting: true,
      });

      await setMediaSource({
        type: 'webrtc-file',
        title: fileName,
      });
    },
    [setMediaSource, syncAllPeersTracks, updateLocalCinemaStream, updateMyParticipantDoc]
  );

  const emitPlaybackUpdate = useCallback(
    async (payload: PlaybackUpdatePayload) => {
      const current = roomStateRef.current?.playback || {
        isPlaying: false,
        position: 0,
        playbackRate: 1,
        updatedAt: Date.now(),
      };
      const now = Date.now();
      const estimatedPos = current.isPlaying
        ? current.position + ((now - current.updatedAt) / 1000) * current.playbackRate
        : current.position;

      const nextPlayback: PlaybackState = {
        isPlaying: typeof payload.isPlaying === 'boolean' ? payload.isPlaying : current.isPlaying,
        position:
          typeof payload.position === 'number' && Number.isFinite(payload.position) && payload.position >= 0
            ? payload.position
            : Math.max(0, estimatedPos),
        playbackRate:
          typeof payload.playbackRate === 'number' && Number.isFinite(payload.playbackRate)
            ? payload.playbackRate
            : current.playbackRate,
        updatedAt: now,
      };

      try {
        await updateDoc(doc(db, 'rooms', roomId), { playback: nextPlayback });
      } catch (err) {
        console.error('[Zarko Studio Playback Sync Error]', err);
      }
    },
    [roomId]
  );

  const emitPlaybackHeartbeat = useCallback(
    async (payload: { position: number; isPlaying: boolean; playbackRate: number }) => {
      try {
        await updateDoc(doc(db, 'rooms', roomId), {
          playback: {
            isPlaying: payload.isPlaying,
            position: payload.position,
            playbackRate: payload.playbackRate,
            updatedAt: Date.now(),
          },
        });
      } catch (err) {
        console.error('[Zarko Studio Playback Heartbeat Error]', err);
      }
    },
    [roomId]
  );

  const toggleGuestControl = useCallback(
    async (allow: boolean) => {
      try {
        await updateDoc(doc(db, 'rooms', roomId), { guestsCanControl: Boolean(allow) });
      } catch (err) {
        setMediaNotice(formatFirebaseError(err, 'Unable to update guest permissions.'));
      }
    },
    [roomId]
  );

  const sendChatMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim().slice(0, 1000);
      if (!trimmed) return;
      try {
        await addDoc(collection(db, 'rooms', roomId, 'messages'), {
          senderId: participantId,
          senderName: displayName,
          text: trimmed,
          timestamp: Date.now(),
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        setMediaNotice(formatFirebaseError(err, 'Failed to send chat message.'));
      }
    },
    [displayName, participantId, roomId]
  );

  const leaveRoom = useCallback(async () => {
    if (cleanedUpRef.current) return;
    cleanedUpRef.current = true;
    for (const peerId of Array.from(peersRef.current.keys())) {
      closePeerConnection(peerId);
    }
    localCamStreamRef.current?.getTracks().forEach((t) => t.stop());
    localCinemaStreamRef.current?.getTracks().forEach((t) => t.stop());
    localCamStreamRef.current = null;
    localCinemaStreamRef.current = null;
    try {
      await deleteDoc(doc(db, 'rooms', roomId, 'participants', participantId));
    } catch (err) {
      console.error('[Zarko Studio Leave Room Error]', err);
    }
  }, [closePeerConnection, participantId, roomId]);

  const me: Participant | undefined = roomState?.participants.find((p) => p.id === participantId);
  const isHost = Boolean(me?.isHost || roomState?.hostId === participantId);
  const canControl = Boolean(isHost || roomState?.guestsCanControl);

  return {
    socketId: participantId,
    connected: !joinError && Boolean(roomState),
    joinError,
    roomState,
    clockOffsetMs: 0,
    unreadCount,
    me,
    isHost,
    canControl,
    micOn,
    camOn,
    quality,
    mediaNotice,
    clearMediaNotice: () => setMediaNotice(null),
    localCamStream,
    localCinemaStream,
    remoteCamStreams,
    remoteCinemaStream,
    streamRevision,
    toggleMic,
    toggleCam,
    setQuality,
    startScreenShare,
    startLocalFileBroadcast,
    stopCinemaStream,
    setMediaSource,
    emitPlaybackUpdate,
    emitPlaybackHeartbeat,
    toggleGuestControl,
    sendChatMessage,
    leaveRoom,
  };
}
