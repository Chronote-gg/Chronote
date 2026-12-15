//! The WAV writer always writes first. This tap only offers 100 ms blocks
//! to a bounded queue and never waits for the preview worker.
use std::{
    sync::{
        mpsc::{self, Receiver, SyncSender, TrySendError},
        Arc, Mutex,
    },
    time::Instant,
};

const FRAMES: usize = 4800;
const BLOCK_MILLIS: u64 = 100;
const MAX_BLOCKS: usize = 60;
const TRAILING_QUIET_BLOCKS: usize = 4;

#[derive(Default, Clone)]
pub(super) struct Output(Arc<Mutex<Option<SyncSender<Block>>>>);

impl Output {
    pub(super) fn open(&self) -> Receiver<Block> {
        let (sender, receiver) = mpsc::sync_channel(20);
        if let Ok(mut slot) = self.0.lock() {
            *slot = Some(sender);
        }
        receiver
    }
    pub(super) fn close(&self) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = None;
        }
    }
    pub(super) fn tap(&self, start: Instant) -> Tap {
        Tap {
            start,
            output: self.clone(),
            position: 0,
            sender: None,
            samples: Vec::new(),
            gap: false,
        }
    }
}

pub(crate) struct Tap {
    start: Instant,
    output: Output,
    position: usize,
    sender: Option<SyncSender<Block>>,
    samples: Vec<i16>,
    gap: bool,
}
pub(super) struct Block {
    offset: u64,
    samples: Vec<i16>,
    gap: bool,
}

impl Tap {
    pub(crate) fn observe(&mut self, sample: f32) {
        if self.position == 0 {
            self.sender = self.output.0.try_lock().ok().and_then(|slot| slot.clone());
            if self.sender.is_none() {
                self.gap = false;
            }
        }
        self.position += 1;
        if self.sender.is_some() {
            self.samples
                .push((sample.clamp(-1.0, 1.0) * 32767.0) as i16);
        }
        if self.position < FRAMES {
            return;
        }
        self.position = 0;
        let Some(sender) = self.sender.take() else {
            return;
        };
        let samples = std::mem::take(&mut self.samples);
        let offset = (self.start.elapsed().as_millis() as u64).saturating_sub(BLOCK_MILLIS);
        self.gap = matches!(
            sender.try_send(Block {
                offset,
                samples,
                gap: self.gap
            }),
            Err(TrySendError::Full(_))
        );
    }
}

#[derive(Default)]
pub(super) struct Phrase {
    pub offset: u64,
    pub samples: Vec<i16>,
    quiet: usize,
}

impl Phrase {
    pub(super) fn push(&mut self, block: Block) -> (bool, bool) {
        // Never join speech across dropped audio. The recognizer can miss
        // words here, but the WAV and its timeline are independent of the queue.
        if block.gap {
            *self = Self::default();
        }
        let quiet = !block
            .samples
            .iter()
            .any(|sample| sample.unsigned_abs() >= 256);
        if self.samples.is_empty() {
            if quiet {
                return (false, block.gap);
            }
            self.offset = block.offset;
        }
        self.samples.extend_from_slice(&block.samples);
        self.quiet = if quiet { self.quiet + 1 } else { 0 };
        (
            self.quiet >= TRAILING_QUIET_BLOCKS || self.samples.len() >= MAX_BLOCKS * FRAMES,
            block.gap,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn block(tap: &mut Tap, value: f32) {
        for _ in 0..FRAMES {
            tap.observe(value);
        }
    }
    #[test]
    fn audio_before_an_opt_in_and_after_closing_never_reaches_a_new_queue() {
        let output = Output::default();
        let mut tap = output.tap(Instant::now());
        block(&mut tap, 0.2);
        let first = output.open();
        block(&mut tap, 0.3);
        output.close();
        block(&mut tap, 0.4);
        let second = output.open();
        block(&mut tap, 0.5);
        assert_eq!(first.try_recv().unwrap().samples[0], 9830);
        assert!(first.try_recv().is_err());
        assert_eq!(second.try_recv().unwrap().samples[0], 16383);
        assert!(second.try_recv().is_err());
    }
    #[test]
    fn a_slow_recognizer_drops_preview_blocks_instead_of_stalling_capture() {
        let output = Output::default();
        let rx = output.open();
        let mut tap = output.tap(Instant::now());
        for _ in 0..22 {
            block(&mut tap, 0.2);
        }
        assert_eq!(rx.try_iter().count(), 20);
        block(&mut tap, 0.4);
        assert!(rx.try_recv().unwrap().gap);
        block(&mut tap, 0.4);
        assert!(!rx.try_recv().unwrap().gap);
    }
    #[test]
    fn speech_ends_at_a_pause_or_the_window_limit_and_does_not_cross_gaps() {
        let mut phrase = Phrase::default();
        let chunk = |offset, value, gap| Block {
            offset,
            samples: vec![value; FRAMES],
            gap,
        };
        assert_eq!(phrase.push(chunk(100, 0, false)), (false, false));
        assert!(phrase.samples.is_empty());
        phrase.push(chunk(200, 512, false));
        assert_eq!(phrase.push(chunk(600, 1024, true)), (false, true));
        assert_eq!(phrase.offset, 600);
        assert_eq!(phrase.samples.len(), FRAMES);
        for n in 1..=4 {
            assert_eq!(phrase.push(chunk(600 + n * 100, 0, false)).0, n == 4);
        }
        let mut long = Phrase::default();
        for i in 1..=MAX_BLOCKS {
            assert_eq!(long.push(chunk(100, 512, false)).0, i == MAX_BLOCKS);
        }
    }
}
