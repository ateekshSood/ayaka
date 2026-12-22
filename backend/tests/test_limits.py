from ayaka_api.limits import RateLimiter, ip_key


def test_window_slides_and_old_visitors_are_forgotten():
    now = [0.0]
    limiter = RateLimiter(clock=lambda: now[0])
    assert [limiter.allow("a", 2, 60) for _ in range(3)] == [True, True, False]
    assert limiter.allow("b", 2, 60)
    now[0] = 61
    assert limiter.allow("a", 2, 60)
    now[0] = 500
    limiter.allow("c", 2, 60)
    assert set(limiter._hits) == {"c"}


def test_ip_key():
    assert ip_key("1.2.3.4") == "1.2.3.4"
    assert ip_key("2001:db8::1") == ip_key("2001:db8::ffff") != ip_key("2001:db8:0:1::1")
    assert ip_key(None) == ip_key("nonsense") == "unknown"
