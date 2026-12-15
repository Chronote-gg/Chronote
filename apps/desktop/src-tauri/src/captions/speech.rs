//! Windows' installed US English desktop recognizer, on a dedicated worker.
//! The only input is a bounded memory stream. Never open the default device.

use std::{
    ffi::c_void,
    time::{Duration, Instant},
};
use windows::{
    core::{w, IUnknown, Interface, Result, GUID, PCWSTR, PWSTR},
    Win32::{
        Foundation::{E_ABORT, E_FAIL},
        Media::{Audio::WAVEFORMATEX, Speech::*},
        System::Com::{StructuredStorage::CreateStreamOnHGlobal, *},
    },
};

// The SDK exposes this format ID as a static symbol in sapi.lib.
#[link(name = "sapi", kind = "static", modifiers = "-bundle")]
extern "C" {
    static SPDFID_WaveFormatEx: GUID;
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: every guard corresponds to a successful initialization on this thread.
        unsafe { CoUninitialize() }
    }
}

pub(super) struct Recognizer {
    token: ISpObjectToken,
    _apartment: Apartment,
}

impl Recognizer {
    pub(super) fn open() -> Result<Self> {
        // SAFETY: initialize and use COM on this worker only. The token and all of
        // its references are dropped before the apartment. SetId never creates a key.
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            let apartment = Apartment;
            let token: ISpObjectToken =
                CoCreateInstance(&SpObjectToken, None, CLSCTX_INPROC_SERVER)?;
            token.SetId(PCWSTR::null(), w!(r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech\Recognizers\Tokens\MS-1033-80-DESK"),false)?;
            Ok(Self {
                token,
                _apartment: apartment,
            })
        }
    }

    pub(super) fn transcribe(&self, pcm: &[i16], active: impl Fn() -> bool) -> Result<String> {
        let stream = memory_audio(pcm)?;
        // SAFETY: every object is an in-process SAPI interface on the current
        // apartment. Select the installed engine and stream before enabling dictation.
        unsafe {
            let recognizer: ISpRecognizer =
                CoCreateInstance(&SpInprocRecognizer, None, CLSCTX_INPROC_SERVER)?;
            recognizer.SetRecognizer(&self.token)?;
            recognizer.SetInput(&stream, false)?;
            let context = recognizer.CreateRecoContext()?;
            context.SetNotifyWin32Event()?;
            // SAPI's SPFEI macro includes both reserved bits with each event selector.
            let mask = [
                SPEI_END_SR_STREAM,
                SPEI_RECOGNITION,
                SPEI_RESERVED1,
                SPEI_RESERVED2,
            ]
            .into_iter()
            .fold(0u64, |v, f| v | (1u64 << f.0));
            context.SetInterest(mask, mask)?;
            let grammar = context.CreateGrammar(0)?;
            grammar.LoadDictation(PCWSTR::null(), SPLO_STATIC)?;
            grammar.SetDictationState(SPRS_ACTIVE)?;
            collect(&context, active)
        }
    }
}

fn memory_audio(pcm: &[i16]) -> Result<ISpStream> {
    let size = u32::try_from(std::mem::size_of_val(pcm))
        .map_err(|_| windows::core::Error::from(E_FAIL))?;
    // SAFETY: the stream takes ownership of its allocation. Write copies exactly
    // the supplied byte count synchronously. Input is 48 kHz mono PCM on Windows.
    unsafe {
        let base = CreateStreamOnHGlobal(Default::default(), true)?;
        let mut written = 0;
        base.Write(pcm.as_ptr().cast(), size, Some(&mut written))
            .ok()?;
        if written != size {
            return Err(E_FAIL.into());
        }
        base.Seek(0, STREAM_SEEK_SET, None)?;
        let stream: ISpStream = CoCreateInstance(&SpStream, None, CLSCTX_INPROC_SERVER)?;
        let format = WAVEFORMATEX {
            wFormatTag: 1,
            nChannels: 1,
            nSamplesPerSec: 48000,
            nAvgBytesPerSec: 96000,
            nBlockAlign: 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        stream.SetBaseStream(&base, &raw const SPDFID_WaveFormatEx, &format)?;
        Ok(stream)
    }
}

fn collect(context: &ISpRecoContext, active: impl Fn() -> bool) -> Result<String> {
    let start = Instant::now();
    let mut text = vec![];
    while active() && start.elapsed() < Duration::from_secs(7) {
        let mut event = SPEVENT::default();
        let mut fetched = 0;
        // SAFETY: GetEvents is given room for exactly one event. A zero count
        // after a timeout does not transfer an event or an interface.
        unsafe {
            context.GetEvents(1, &mut event, &mut fetched)?;
            if fetched == 0 {
                context.WaitForNotifyEvent(100)?;
                continue;
            }
        }
        let id = SPEVENTENUM(event._bitfield & 0xffff);
        // SAFETY: pass each fetched event exactly once, including the end marker.
        if let Some(line) = unsafe { take_event_text(id, event) }? {
            text.push(line);
        }
        if id == SPEI_END_SR_STREAM {
            return Ok(text.join(" "));
        }
    }
    Err(E_ABORT.into())
}

unsafe fn take_event_text(id: SPEVENTENUM, event: SPEVENT) -> Result<Option<String>> {
    let kind = SPEVENTLPARAMTYPE(event._bitfield >> 16);
    let raw = event.lParam.0 as *mut c_void;
    if raw.is_null() {
        return Ok(None);
    }
    // SAPI transfers a reference or a task-allocated buffer, as in SpClearEvent.
    match kind {
        SPET_LPARAM_IS_OBJECT | SPET_LPARAM_IS_TOKEN => {
            let object = IUnknown::from_raw(raw);
            if id == SPEI_RECOGNITION {
                let result: ISpRecoResult = object.cast()?;
                let mut value = PWSTR::null();
                result.GetText(0, u32::MAX, true, &mut value, None)?;
                if !value.is_null() {
                    let text = value.to_string();
                    CoTaskMemFree(Some(value.as_ptr().cast()));
                    return Ok(Some(text?));
                }
            }
        }
        SPET_LPARAM_IS_POINTER | SPET_LPARAM_IS_STRING => CoTaskMemFree(Some(raw)),
        _ => {}
    }
    Ok(None)
}
