def pytest_configure(config):
    config.addinivalue_line("markers", "slow: runs the full simulation for several days")
