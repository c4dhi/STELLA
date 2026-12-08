"""_SynthesizerPool: lease, release, abandon, replace, drain.

The invariant every test here defends is LANE CONSERVATION: after any release
path the pool still holds exactly `size` synthesizers. A pool that shrinks when
something goes wrong eventually starves acquire() forever, and the symptom is a
session that never speaks again: a long way from the stop_speaking failure
that caused it.

    cd tts-service && python -m pytest tests/test_azure_pool.py

pytest-only (fixtures + monkeypatch). Async code runs through fakes.run(); no
sleeps and no wall-clock assertions.
"""

import asyncio

import pytest

import fakes
from providers.azure_provider import _SynthesizerPool


class Lane:
    """A synthesizer-shaped object that records stop attempts."""

    def __init__(self, label, stop_error=None):
        self.label = label
        self.stops = 0
        self.stop_error = stop_error

    def stop_speaking_async(self):
        self.stops += 1
        if self.stop_error is not None:
            return fakes.FakeResultFuture(error=self.stop_error)
        return fakes.FakeResultFuture(None)

    def __repr__(self):
        return f"Lane({self.label!r})"


class LaneFactory:
    def __init__(self, error=None, stop_error=None):
        self.calls = 0
        self.error = error
        self.stop_error = stop_error

    def __call__(self):
        self.calls += 1
        if self.error is not None:
            raise self.error
        return Lane(f"lane-{self.calls}", stop_error=self.stop_error)


def drain_to_list(pool):
    """Everything currently idle in the pool, without awaiting."""
    items = []
    while pool._idle is not None and not pool._idle.empty():
        items.append(pool._idle.get_nowait())
    for item in reversed(items):  # last in, first out: keep the order
        pool._idle.put_nowait(item)
    return items


# ---------------------------------------------------------------------------
# construction
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("requested,expected", [(1, 1), (4, 4), (0, 1), (-3, 1)])
def test_size_is_clamped_to_at_least_one(requested, expected):
    pool = _SynthesizerPool(LaneFactory(), requested)
    assert pool.size == expected


def test_fill_builds_exactly_size_synthesizers():
    factory = LaneFactory()
    pool = _SynthesizerPool(factory, 3)
    pool.fill()
    assert factory.calls == 3
    assert len(drain_to_list(pool)) == 3


def test_acquire_before_fill_raises():
    pool = _SynthesizerPool(LaneFactory(), 2)
    with pytest.raises(RuntimeError, match="not initialized"):
        fakes.run(pool.acquire())


# ---------------------------------------------------------------------------
# lease / release
# ---------------------------------------------------------------------------

def test_each_concurrent_lease_gets_a_different_synthesizer():
    async def scenario():
        pool = _SynthesizerPool(LaneFactory(), 3)
        pool.fill()
        leases = [await pool.acquire() for _ in range(3)]
        assert len({id(lane) for lane in leases}) == 3
        for lane in leases:
            await pool.release(lane)
        assert len(drain_to_list(pool)) == 3

    fakes.run(scenario())


def test_the_synthesizer_released_last_is_leased_next():
    # Nothing connects before the first request, so a synthesizer's first
    # lease opens its connection. Sentences in a row must stay on the one that
    # is already connected instead of taking each synthesizer in turn.
    async def scenario():
        pool = _SynthesizerPool(LaneFactory(), 4)
        pool.fill()
        first = await pool.acquire()
        await pool.release(first)

        for _ in range(6):
            lane = await pool.acquire()
            assert lane is first
            await pool.release(lane)

    fakes.run(scenario())


def test_only_as_many_synthesizers_are_used_as_requests_overlap():
    async def scenario():
        pool = _SynthesizerPool(LaneFactory(), 4)
        pool.fill()
        used = set()

        for _ in range(3):  # three rounds of two overlapping requests
            one = await pool.acquire()
            two = await pool.acquire()
            used.update({id(one), id(two)})
            await pool.release(one)
            await pool.release(two)

        assert len(used) == 2

    fakes.run(scenario())


def test_acquire_blocks_when_empty_and_unblocks_on_release():
    async def scenario():
        pool = _SynthesizerPool(LaneFactory(), 1)
        pool.fill()
        held = await pool.acquire()

        waiter = asyncio.create_task(pool.acquire())
        for _ in range(5):  # yield, don't sleep
            await asyncio.sleep(0)
        assert not waiter.done(), "acquire must wait when every lane is leased"

        await pool.release(held)
        got = await asyncio.wait_for(waiter, timeout=5)
        assert got is held

    fakes.run(scenario())


def test_release_of_a_drained_synthesis_does_not_stop_it():
    async def scenario():
        pool = _SynthesizerPool(LaneFactory(), 1)
        pool.fill()
        lane = await pool.acquire()
        await pool.release(lane, abandoned=False)
        assert lane.stops == 0
        assert drain_to_list(pool) == [lane]

    fakes.run(scenario())


def test_release_of_an_abandoned_synthesis_stops_it_exactly_once():
    async def scenario():
        pool = _SynthesizerPool(LaneFactory(), 1)
        pool.fill()
        lane = await pool.acquire()
        await pool.release(lane, abandoned=True)
        assert lane.stops == 1
        # Same lane back: a stop that worked leaves it reusable and warm.
        assert drain_to_list(pool) == [lane]

    fakes.run(scenario())


# ---------------------------------------------------------------------------
# failure paths: all of them conserve lanes
# ---------------------------------------------------------------------------

def test_a_synthesizer_that_will_not_stop_is_replaced():
    async def scenario():
        factory = LaneFactory(stop_error=RuntimeError("stop failed"))
        pool = _SynthesizerPool(factory, 2)
        pool.fill()
        assert factory.calls == 2

        lane = await pool.acquire()
        await pool.release(lane, abandoned=True)

        assert lane.stops == 1
        assert factory.calls == 3, "a stuck synthesizer must be rebuilt"
        idle = drain_to_list(pool)
        assert len(idle) == 2, "lane conservation"
        assert lane not in idle, "the stuck synthesizer must not be handed out again"

    fakes.run(scenario())


def test_a_failed_stop_and_a_failed_replacement_still_return_the_lane():
    """Degraded beats missing.

    An un-stopped synthesizer only makes the *next* request on it queue behind
    a backlog. A pool that shrank instead would starve acquire() permanently.
    """

    async def scenario():
        factory = LaneFactory(stop_error=RuntimeError("stop failed"))
        pool = _SynthesizerPool(factory, 2)
        pool.fill()
        lane = await pool.acquire()

        factory.error = RuntimeError("cannot build another synthesizer")
        await pool.release(lane, abandoned=True)

        idle = drain_to_list(pool)
        assert len(idle) == 2, "lane conservation even when replacement fails"
        assert lane in idle

    fakes.run(scenario())


def test_repeated_abandoned_releases_never_change_the_lane_count():
    async def scenario():
        factory = LaneFactory(stop_error=RuntimeError("stop failed"))
        pool = _SynthesizerPool(factory, 3)
        pool.fill()
        for _ in range(10):
            lane = await pool.acquire()
            await pool.release(lane, abandoned=True)
            assert len(drain_to_list(pool)) == 3

    fakes.run(scenario())


# ---------------------------------------------------------------------------
# drain
# ---------------------------------------------------------------------------

def test_drain_makes_acquire_raise():
    async def scenario():
        pool = _SynthesizerPool(LaneFactory(), 2)
        pool.fill()
        pool.drain()
        with pytest.raises(RuntimeError, match="not initialized"):
            await pool.acquire()

    fakes.run(scenario())


def test_release_after_drain_is_a_no_op():
    async def scenario():
        factory = LaneFactory()
        pool = _SynthesizerPool(factory, 1)
        pool.fill()
        lane = await pool.acquire()
        pool.drain()
        await pool.release(lane, abandoned=True)  # must not raise
        assert lane.stops == 0, "a drained pool has nothing to stop for"
        assert factory.calls == 1

    fakes.run(scenario())
