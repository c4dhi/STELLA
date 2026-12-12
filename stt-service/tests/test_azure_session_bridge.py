"""AzureSTTSession: the bridge between the SDK's threads and the audio path.

``process_audio`` is a synchronous call per chunk; the Speech SDK is
callback-driven on its own threads. Everything in this file is about that
boundary: run ids and stale events, error propagation, the bounded queue,
teardown ordering, the async-handle reaper, and what happens when several SDK
threads produce at once.

Two of these guard failures that are easy to reintroduce: the late final that
prefixed the next utterance, and the native handles that leak unless every
``ResultFuture`` is resolved.

    cd stt-service && python -m pytest tests/test_azure_session_bridge.py
"""

import queue
import threading

import pytest

import fakes  # noqa: E402
from fakes import MS_PER_WINDOW  # noqa: E402


def _tick(session, clock, ms=MS_PER_WINDOW):
    clock.advance(ms)
    return session.process_audio(fakes.silence_window().tobytes())


# --------------------------------------------------------------------------
# Run ids: events that outlive the run that produced them
# --------------------------------------------------------------------------
def test_a_late_final_from_the_previous_run_never_prefixes_the_next_utterance(
    session, vad, clock, azure, session_config
):
    """REPRODUCED against westeurope: Azure's real final lands 126-160 ms
    after the stop, i.e. after a 300 ms-or-shorter budget may already have
    degraded utterance N: and, without the run-id check, while utterance N+1
    is open, where ``_join_prefix`` prepends all of N to it. Turn 1 then goes
    to the LLM twice and turn 2 is corrupted.

    The ordering below is the SDK's real one: ``recognized`` for run N arrives
    BEFORE run N's ``canceled(EndOfStream)``, and utterance N+1 has already
    opened by then (it is buffering audio behind the unfinished stop). The
    protection rests on ``_do_start`` for run N+1 only running once run N's
    stopped event has been drained: a final delivered after that point would
    still be misattributed, because ``_on_recognized`` stamps ``self._run_id``
    at callback time.
    """
    fakes.open_utterance(session, vad, clock)
    azure.partial("Hello this is a test")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    fakes.endpoint(session, vad, clock)

    clock.advance(session_config["flush_budget_ms"] + 1)
    degraded = session.process_audio(fakes.silence_window().tobytes())
    assert [e.text for e in degraded] == ["Hello this is a test"]

    # Utterance 2 opens while run 1's stop is still in flight.
    fakes.open_utterance(session, vad, clock)
    assert session.state == "SPEAKING"

    # Only now does Azure answer utterance 1, and then close its run.
    azure.final("Hello this is a test", confidence=0.88)
    late = _tick(session, clock)
    assert late == []
    assert session.stale_events == 1

    # Run 1 closes; draining that is what finally starts run 2.
    azure.stopped()
    _tick(session, clock)
    assert session._utterance_run_id == 2

    # Utterance 2 must be clean.
    azure.partial("Did you sleep well")
    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    assert [e.text for e in events] == ["Did you sleep well"]
    assert session._latest_partial == "Did you sleep well"
    assert session._final_prefix == ""


def test_a_stale_partial_is_counted_and_dropped(session, vad, clock, azure_module):
    fakes.open_utterance(session, vad, clock)

    # Constructed by hand: the SDK stamps the CURRENT run id at callback time,
    # so an old run id can only be injected directly.
    session._emit(azure_module._AzureEvent("partial", text="von gestern", run_id=0))
    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    assert events == []
    assert session.stale_events == 1
    assert session._latest_partial == ""


def test_an_empty_stale_event_is_dropped_without_being_counted(
    session, vad, clock, azure_module
):
    fakes.open_utterance(session, vad, clock)

    session._emit(azure_module._AzureEvent("final", text="", run_id=0))
    fakes.drive(session, vad, clock, speech=True, windows=1)

    assert session.stale_events == 0        # routine, and must stay quiet


def test_a_stopped_from_an_older_run_does_not_tear_down_the_live_run(
    session, vad, clock, azure_module, recognizer
):
    fakes.open_utterance(session, vad, clock)
    assert session._recognition_running is True

    session._emit(azure_module._AzureEvent("stopped", run_id=0))
    fakes.drive(session, vad, clock, speech=True, windows=1)

    assert session._recognition_running is True
    assert recognizer.calls.count("start") == 1     # and no second start


def test_azure_stopping_mid_utterance_restarts_recognition_exactly_once(
    session, vad, clock, azure, recognizer
):
    fakes.open_utterance(session, vad, clock)

    azure.stopped()             # both halves, as the SDK always sends them
    fakes.drive(session, vad, clock, speech=True, windows=1)

    assert recognizer.calls.count("start") == 2     # not three
    assert session._recognition_running is True
    assert session.state == "SPEAKING"


# --------------------------------------------------------------------------
# Errors propagate
# --------------------------------------------------------------------------
def test_an_azure_error_propagates_out_of_process_audio(session, vad, clock, azure,
                                                        azure_module):
    """The mandatory one. A recognition failure must reach the caller, which
    ends the gRPC stream with a traceback: never a silent degrade."""
    fakes.open_utterance(session, vad, clock)

    azure.error(code="401", details="Invalid subscription key")

    with pytest.raises(azure_module.AzureSTTError) as caught:
        _tick(session, clock)
    assert "401" in str(caught.value)


def test_the_error_is_sticky_on_every_later_call(session, vad, clock, azure,
                                                 azure_module):
    fakes.open_utterance(session, vad, clock)
    azure.error()

    for _ in range(3):
        with pytest.raises(azure_module.AzureSTTError):
            _tick(session, clock)


def test_draining_stops_at_the_error_and_does_not_act_on_what_follows(
    session, vad, clock, azure, azure_module, recognizer
):
    """Restarting recognition into a failing session is pointless, and the
    queued `stopped` behind the error must not do it."""
    fakes.open_utterance(session, vad, clock)
    starts_before = recognizer.calls.count("start")

    azure.error()
    azure.stopped()

    with pytest.raises(azure_module.AzureSTTError):
        _tick(session, clock)
    assert recognizer.calls.count("start") == starts_before


def test_an_error_that_lands_after_the_drain_raises_on_the_very_next_call(
    session, vad, clock, azure, azure_module
):
    """An SDK thread can fire while ``process_audio`` is already past
    ``_drain``. That call finishes normally: the event is still in the queue,
    not yet in ``_error``: and the next one raises. One extra audio chunk of
    delay, never a swallowed failure.
    """
    fakes.open_utterance(session, vad, clock)
    fired = []

    def _fire_during_the_window(_window):
        if not fired:
            fired.append(True)
            azure.error()
        return True

    vad.is_speech = _fire_during_the_window

    clock.advance(MS_PER_WINDOW)
    session.process_audio(fakes.speech_window().tobytes())

    with pytest.raises(azure_module.AzureSTTError):
        _tick(session, clock)


def test_a_start_that_raises_becomes_an_error(session, vad, clock, azure_sdk,
                                              azure_module):
    azure_sdk.speechsdk.new_recognizers.fail_on_start = True

    with pytest.raises(azure_module.AzureSTTError) as caught:
        fakes.open_utterance(session, vad, clock)
    assert "start_continuous_recognition" in str(caught.value)


def test_a_stop_that_raises_becomes_an_error(session, vad, clock, recognizer,
                                             azure_module):
    fakes.open_utterance(session, vad, clock)
    recognizer.fail_on_stop = True

    with pytest.raises(azure_module.AzureSTTError) as caught:
        # The MAYBE_ENDING timeout at the top of process_audio returns early,
        # so the flush that fails may be one call ahead of the raise.
        fakes.endpoint(session, vad, clock)
        _tick(session, clock)
    assert "stop_continuous_recognition" in str(caught.value)


def test_a_stop_that_never_completes_raises_after_the_timeout(
    session, vad, clock, azure_module
):
    """A wedged stop leaves the session unable to restart recognition: it would
    transcribe nothing while looking perfectly healthy."""
    fakes.open_utterance(session, vad, clock)
    fakes.endpoint(session, vad, clock)
    assert session._stop_pending is True

    clock.advance(azure_module._STOP_TIMEOUT_MS)

    with pytest.raises(azure_module.AzureSTTError) as caught:
        session.process_audio(fakes.silence_window().tobytes())
    assert "did not complete" in str(caught.value)


def test_the_stop_timeout_is_not_armed_once_the_stop_lands(session, vad, clock, azure):
    fakes.open_utterance(session, vad, clock)
    fakes.endpoint(session, vad, clock)
    azure.stopped()
    _tick(session, clock)
    assert session._stop_pending is False

    clock.advance(10_000)
    assert session.process_audio(fakes.silence_window().tobytes()) == []


# --------------------------------------------------------------------------
# The bounded queue
# --------------------------------------------------------------------------
def test_a_full_queue_drops_the_newest_partials_and_counts_them(
    session, vad, clock, azure, session_config
):
    fakes.open_utterance(session, vad, clock)
    capacity = session_config["event_queue_max"]

    for i in range(capacity + 2):
        azure.partial(f"partial {i}")

    assert session._dropped_partials == 2
    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    # The OLDER ones survive: the newest partial is the one that is cheapest to
    # lose, because the next one supersedes it anyway.
    assert [e.text for e in events] == [f"partial {i}" for i in range(capacity)]


def test_a_final_evicts_partials_to_make_room(session, vad, clock, azure,
                                              session_config):
    fakes.open_utterance(session, vad, clock)
    for i in range(session_config["event_queue_max"]):
        azure.partial(f"partial {i}")

    azure.final("this is the result", confidence=0.9)
    events = fakes.drive(session, vad, clock, speech=True, windows=1)

    assert [e.text for e in events] == ["this is the result"]
    assert session._dropped_partials == session_config["event_queue_max"]


def test_only_partials_are_evicted_never_an_earlier_final_or_stop(
    session, vad, clock, azure, session_config
):
    """A final and the stop that follows it are each the only copy there will
    ever be. Making room for the second must not cost the first."""
    capacity = session_config["event_queue_max"]
    fakes.open_utterance(session, vad, clock)
    fakes.endpoint(session, vad, clock)
    assert session.state == "FLUSHING"

    azure.final("the whole turn", confidence=0.9)
    for i in range(capacity - 1):
        azure.partial(f"late partial {i}")          # the queue is full now
    azure.stopped()                                 # needs room twice

    events = fakes.drive(session, vad, clock, speech=False, windows=1)

    assert [(e.text, e.is_final) for e in events] == [("the whole turn", True)]
    assert round(events[0].confidence, 2) == 0.9
    assert session.degraded_finals == 0
    assert session._stop_pending is False           # and the stop was seen too


def test_a_queue_full_of_finals_raises_instead_of_dropping_one(
    session, vad, clock, azure, azure_module, session_config
):
    """Nothing left to evict: the stream fails loudly. Silently losing a final
    would be a turn that is never answered."""
    fakes.open_utterance(session, vad, clock)

    for i in range(session_config["event_queue_max"] + 1):
        azure.final(f"segment {i}", confidence=0.9)

    with pytest.raises(azure_module.AzureSTTError) as caught:
        _tick(session, clock)
    assert "overflow" in str(caught.value)


# --------------------------------------------------------------------------
# Which run an SDK event belongs to
# --------------------------------------------------------------------------
def _second_utterance_queued_behind_the_first_stop(session, vad, clock, azure):
    """Utterance 1 is flushing with its stop still landing; utterance 2 has
    begun and waits for that stop. From here the test places the SDK's events
    itself, in the order the real SDK delivers them."""
    fakes.open_utterance(session, vad, clock)
    azure.partial("first turn")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    fakes.endpoint(session, vad, clock)
    fakes.drive(session, vad, clock, speech=True, windows=1)     # ends the flush
    assert session.state == "SPEAKING" and session._start_queued is True
    azure.recognizer.auto_session_started = False


def test_the_second_half_of_a_stop_cannot_tear_down_the_next_run(
    session, vad, clock, azure, recognizer
):
    """A stop can be signalled twice. If the first half is acted on (the
    queued run starts) before the second half fires, the second half must
    still be read as the OLD run's, or it stops the new one and starts a third
    on top of a running recognizer."""
    _second_utterance_queued_behind_the_first_stop(session, vad, clock, azure)

    azure.end_of_stream()                     # first half: run 1 is over
    fakes.drive(session, vad, clock, speech=True, windows=1)
    assert recognizer.calls.count("start") == 2          # run 2 was issued

    azure.session_stopped()                   # second half, still run 1's
    fakes.drive(session, vad, clock, speech=True, windows=1)

    assert recognizer.calls.count("start") == 2          # and not a third
    assert session._recognition_running is True

    azure.session_started()                   # now the SDK begins run 2
    azure.partial("second turn")
    events = fakes.drive(session, vad, clock, speech=True, windows=1)
    assert [e.text for e in events] == ["second turn"]


def test_a_final_of_the_old_run_after_the_new_one_was_issued_is_stale(
    session, vad, clock, azure
):
    """The callback fires after the next run was issued. Reading the session's
    own run counter there would attribute the old final to the new utterance
    and prefix the new transcript with the old one."""
    _second_utterance_queued_behind_the_first_stop(session, vad, clock, azure)
    azure.end_of_stream()
    fakes.drive(session, vad, clock, speech=True, windows=1)     # run 2 issued

    azure.final("first turn in full", confidence=0.9)            # run 1's, late
    late = fakes.drive(session, vad, clock, speech=True, windows=1)

    assert [e.text for e in late if e.text] == []
    assert session.stale_events == 1
    assert session._final_prefix == ""

    azure.session_started()
    azure.partial("second turn")
    events = fakes.drive(session, vad, clock, speech=True, windows=1)
    assert [e.text for e in events] == ["second turn"]


def test_an_utterance_that_ends_before_its_queued_start_is_still_recognised(
    session, vad, clock, azure, recognizer, push_stream
):
    """Utterance 2 began while utterance 1's stop was landing, and ended
    before it had landed. Its audio is still held back. It must be sent and
    its final awaited, not resolved as "nothing was said"."""
    fakes.open_utterance(session, vad, clock)
    azure.partial("first turn")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    fakes.endpoint(session, vad, clock)
    events = fakes.drive(session, vad, clock, speech=True, windows=2)   # utterance 2
    second_id = next(e.transcript_id for e in events if e.speech_started)
    fakes.endpoint(session, vad, clock)                                 # ...is over
    assert session.state == "FLUSHING" and session._start_queued is True
    held = session._pending_write_samples
    written_before = push_stream.total_samples
    assert held > 0 and recognizer.calls == ["start", "stop"]

    azure.stopped()                                  # utterance 1's stop lands
    events = fakes.drive(session, vad, clock, speech=False, windows=1)

    assert events == []                              # not resolved as empty
    assert recognizer.calls == ["start", "stop", "start", "stop"]
    assert push_stream.total_samples - written_before == held    # the audio went out
    assert session.state == "FLUSHING"

    azure.final("second turn", confidence=0.9)
    azure.stopped()
    events = fakes.drive(session, vad, clock, speech=False, windows=1)

    assert [(e.text, e.is_final, e.transcript_id) for e in events] == [
        ("second turn", True, second_id)]
    assert session.state == "IDLE"


# --------------------------------------------------------------------------
# close() / teardown
# --------------------------------------------------------------------------
def test_close_before_any_utterance_has_nothing_to_release(session, reaper, azure_sdk):
    # No utterance, no recognizer: the session never talked to Azure.
    session.close()

    assert azure_sdk.speechsdk.recognizers == []
    assert reaper.labels == []
    assert reaper.shutdowns == 0        # the reaper is the provider's, not ours


def test_close_disconnects_every_signal(session, vad, clock, recognizer):
    fakes.open_utterance(session, vad, clock)
    session.close()
    assert [s.disconnect_calls for s in recognizer.signals] == [1] * 5
    assert [s.handlers for s in recognizer.signals] == [[]] * 5


def test_close_stops_recognition_before_submitting_the_teardown(
    session, vad, clock, reaper, recognizer, push_stream
):
    """FIFO reaper: submitting the teardown after the stop future is what
    orders the push stream's close behind the in-flight stop."""
    fakes.open_utterance(session, vad, clock)

    session.close()

    assert reaper.labels[-2:] == [
        "stop_continuous_recognition (release)",
        "session s-test recognizer teardown",
    ]
    assert recognizer.calls.count("stop") == 1
    assert push_stream.closes == 1


def test_close_is_idempotent(session, vad, clock, reaper, push_stream, recognizer):
    fakes.open_utterance(session, vad, clock)
    session.close()
    labels = list(reaper.labels)

    session.close()

    assert reaper.labels == labels
    assert push_stream.closes == 1


def test_close_without_a_running_recognition_only_tears_down(
        session, vad, clock, azure, reaper, recognizer):
    fakes.open_utterance(session, vad, clock)
    fakes.endpoint(session, vad, clock)
    azure.final("Hello", confidence=0.9)
    azure.stopped()
    _tick(session, clock)
    assert session.state == "IDLE"
    labels_before = list(reaper.labels)

    session.close()

    # The turn's own stop already ran; close() adds the teardown and no stop.
    assert reaper.labels[len(labels_before):] == ["session s-test recognizer teardown"]
    assert recognizer.calls.count("stop") == 1
    assert reaper.shutdowns == 0        # the reaper is the provider's, not ours


def test_process_audio_after_close_returns_empty_rather_than_raising(
    session, vad, clock
):
    fakes.open_utterance(session, vad, clock)
    session.close()

    assert session.process_audio(fakes.speech_window().tobytes()) == []


def test_closing_while_flushing_is_clean(session, vad, clock, azure, reaper,
                                         push_stream):
    """Teardown mid-flush: the stream is going away, so the turn is lost: but
    nothing may raise and the push stream must still be closed exactly once."""
    fakes.open_utterance(session, vad, clock)
    azure.partial("Hello")
    fakes.drive(session, vad, clock, speech=True, windows=1)
    fakes.endpoint(session, vad, clock)
    assert session.state == "FLUSHING"

    session.close()

    assert push_stream.closes == 1
    assert session.finalize() == []
    assert session.process_audio(fakes.speech_window().tobytes()) == []
    # Recognition was already stopped by the flush, so close() must not stop again.
    assert reaper.labels[-1] == "session s-test recognizer teardown"
    assert "stop_continuous_recognition (release)" not in reaper.labels


def test_every_result_future_handed_out_is_resolved(session, vad, clock, azure,
                                                    recognizer):
    """The native async handle is released ONLY inside ``ResultFuture.get()``
    and ``ResultFuture`` has no ``__del__``: one leak per utterance otherwise.
    """
    for _ in range(3):
        fakes.open_utterance(session, vad, clock)
        azure.partial("Hello")
        fakes.drive(session, vad, clock, speech=True, windows=1)
        fakes.endpoint(session, vad, clock)
        azure.final("Hello", confidence=0.9)
        azure.stopped()
        _tick(session, clock)

    session.close()

    assert len(recognizer.futures) >= 6          # a start and a stop per turn
    assert [f for f in recognizer.futures if not f.resolved] == []


def test_futures_are_never_resolved_on_the_event_loop(make_session, vad, clock,
                                                      azure_sdk):
    """``ResultFuture.get()`` blocks until the SDK is done. On the audio path
    that would hold up the stream, which is the whole reason the reaper
    exists."""
    recording = fakes.RecordingReaper()
    session = make_session(vad=vad, reaper=recording)

    fakes.open_utterance(session, vad, clock)
    fakes.endpoint(session, vad, clock)
    recognizer = azure_sdk.speechsdk.recognizers[-1]

    assert recording.labels == ["start_continuous_recognition",
                                "stop_continuous_recognition"]
    assert [f for f in recognizer.futures if f.resolved] == []


# --------------------------------------------------------------------------
# The reaper itself (the real class, on its real thread)
# --------------------------------------------------------------------------
def test_reaper_runs_work_in_submission_order(azure_module):
    done = []
    reaper = azure_module._AsyncHandleReaper(name="test-reaper-order")

    for i in range(5):
        reaper.submit(lambda i=i: done.append(i), f"work {i}")
    reaper.shutdown()        # drains everything already submitted, then joins

    assert done == [0, 1, 2, 3, 4]


def test_reaper_survives_a_work_item_that_raises(azure_module):
    done = []
    reaper = azure_module._AsyncHandleReaper(name="test-reaper-raise")

    def _boom():
        raise RuntimeError("the SDK future blew up")

    reaper.submit(_boom, "exploding stop")
    reaper.submit(lambda: done.append("after"), "later work")
    reaper.shutdown()

    assert done == ["after"]


def test_reaper_resolve_ignores_a_missing_future(azure_module):
    reaper = azure_module._AsyncHandleReaper(name="test-reaper-none")
    futures = []
    future = fakes.FakeResultFuture("start", futures)

    reaper.resolve(None, "nothing")
    reaper.resolve(future, "start")
    reaper.shutdown()

    assert future.resolved is True


def test_reaper_shutdown_stops_the_thread(azure_module):
    reaper = azure_module._AsyncHandleReaper(name="test-reaper-shutdown")
    reaper.shutdown()
    assert reaper._thread.is_alive() is False


# --------------------------------------------------------------------------
# Concurrency, bounded and sleep-free
# --------------------------------------------------------------------------
def test_events_from_several_sdk_threads_are_all_accounted_for(
    make_session, vad, clock, azure_sdk
):
    per_thread, threads = 25, 4
    session = make_session(vad=vad, config=_wide_queue_config())
    fakes.open_utterance(session, vad, clock)
    bridge = fakes.Bridge(azure_sdk.speechsdk.recognizers[-1])

    observed = []
    stop = threading.Event()

    def _produce(tag):
        for i in range(per_thread):
            bridge.partial(f"t{tag}-{i}")

    def _consume():
        while not stop.is_set():
            observed.extend(session._drain(clock.time()))

    consumer = threading.Thread(target=_consume, name="drainer")
    consumer.start()
    producers = [threading.Thread(target=_produce, args=(t,), name=f"sdk-{t}")
                 for t in range(threads)]
    for producer in producers:
        producer.start()
    for producer in producers:
        producer.join()
    stop.set()
    consumer.join()
    observed.extend(session._drain(clock.time()))

    assert session._dropped_partials == 0
    assert len(observed) == per_thread * threads


def _wide_queue_config():
    from conftest import SESSION_CONFIG
    config = dict(SESSION_CONFIG)
    config["event_queue_max"] = 4096      # nothing may be dropped, so the count
    return config                         # is an exact equality, not a bound


def test_concurrent_sessions_produce_zero_vad_errors(provider, clock, fake_vad_factory):
    """One VAD per session. A ``VadModel`` shared between sessions mixes their
    audio into one recurrent state: decisions flip, including the onset
    windows ``speech_started`` fires on.

    ``fakes.ScriptedVAD`` reproduces that ownership rule, and the sibling test
    below proves this driver really does catch a shared model.
    """
    run = _drive_sessions_concurrently(provider, clock, count=4)

    assert fake_vad_factory.registry.violations == []
    assert run.errors == []
    assert run.started == [1, 1, 1, 1]        # every session heard its own onset
    assert len({id(v) for v in run.vads}) == 4


def test_the_isolation_probe_would_catch_a_shared_vad(provider, clock, azure_module,
                                                      fake_vad_factory, monkeypatch):
    """Meta-test: with ONE model behind every session, the same driver reports
    violations, and the sessions that hit them fail. Without this, a green
    suite would prove nothing."""
    violations = fake_vad_factory.registry.violations
    shared = fakes.ScriptedVAD(violations=violations)
    monkeypatch.setattr(azure_module, "create_vad", lambda model_path, threshold: shared)

    run = _drive_sessions_concurrently(provider, clock, count=4)

    assert len({id(v) for v in run.vads}) == 1
    assert violations != []
    # A VAD that fails is not swallowed: the stream of that session fails.
    assert run.errors != []


def _drive_sessions_concurrently(provider, clock, count):
    """Run ``count`` sessions on ``count`` threads, one utterance each."""
    from types import SimpleNamespace

    sessions = [provider.create_session(f"s-{i}", f"p-{i}") for i in range(count)]
    assert all(s is not None for s in sessions)
    for session in sessions:
        session.set_language_hint("en")
        session._ensure_vad()       # built at the first audio; needed up front here
    started = [0] * count
    errors = []
    barrier = threading.Barrier(count)

    def _run(index):
        session = sessions[index]
        try:
            barrier.wait(timeout=10)          # maximise the overlap
            for _ in range(20):
                events = fakes.drive(session, session.vad_model, clock,
                                     speech=True, windows=1)
                started[index] += sum(1 for e in events if e.speech_started)
        except Exception as e:                # pragma: no cover - failure path
            errors.append(f"{type(e).__name__}: {e}")

    threads = [threading.Thread(target=_run, args=(i,), name=f"session-{i}")
               for i in range(count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
    result = SimpleNamespace(started=started, errors=errors,
                             vads=[s.vad_model for s in sessions])
    for session in sessions:
        session.close()
    return result
