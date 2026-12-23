"""MacBox Python Spider helper entry point.

The host starts this file as ``python -I -S -B -X utf8 macbox_py_helper.py``
inside a macOS ``sandbox-exec`` profile with an empty temporary working
directory. The Spider source arrives on stdin as one JSON line and is never
written to disk.

Exit codes: 0 = result sent, 78 = OS sandbox self-test failed, 79 = the
interpreter is too old.
"""
import os
import sys

_HELPER_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, _HELPER_DIR)

from macbox_py import bridge, hostapi, packages, sandbox, spider  # noqa: E402

_exit = os._exit


def _flush_guest_output():
    """os._exit skips stdio buffers; guest prints are diagnostics for the host."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.flush()
        except BaseException:  # noqa: BLE001 - never fail an operation over a log flush
            pass


def _fail(message, code):
    sys.stderr.write(message + '\n')
    sys.stderr.flush()
    _exit(code)


def verify_os_sandbox(loopback_port):
    """Confirm the OS profile really denies file reads and networking.

    This runs before the in-process audit hook exists, so a pass means the
    operating system blocked the probes, not this helper.
    """
    problems = []
    for path in ('/etc/passwd', '/etc/hosts'):
        try:
            with open(path, 'rb') as handle:
                handle.read(1)
            problems.append('可读取 %s' % path)
        except OSError:
            pass
    try:
        names = os.listdir('/Users')
        if names:
            problems.append('可列出 /Users')
    except OSError:
        pass
    try:
        import socket
        connection = socket.create_connection(('127.0.0.1', int(loopback_port)), 0.5)
        connection.close()
        problems.append('可连接本机端口')
    except (OSError, ValueError, TypeError):
        pass
    return problems


def main():
    invocation = bridge.read_invocation()
    if sys.version_info < (3, 9) or not hasattr(sys, 'addaudithook'):
        _fail('Python Spider helper 需要 Python 3.9 或更高版本', 79)
    if invocation.get('sandboxMode') == 'os':
        problems = verify_os_sandbox(invocation.get('loopbackPort'))
        if problems:
            _fail('沙箱自检失败：' + '；'.join(problems), 78)
    # The OS profile denies getcwd(), so the host tells us the directory it
    # created for this operation.
    cwd = invocation.get('workDir') or ''
    sys.path.remove(_HELPER_DIR)
    requests = hostapi.install(bridge.HttpBridge(invocation['limits']))
    bundled = packages.load(invocation.get('packages', 'auto'))
    hostapi.install_spider(requests, packages.BUNDLED if bundled else ())
    # The bundle is on sys.path by now, so the roots include its files and a
    # late import inside the guest may still read them.
    open_roots = sandbox.read_roots()
    guest_builtins = sandbox.seal(
        invocation['limits'], cwd, open_roots,
        packages.EXTRA_MODULES if bundled else (),
        packages.EXTRA_PACKAGE_ROOTS if bundled else ())
    try:
        value = spider.run(invocation, guest_builtins)
    except spider.UnsupportedFeature as error:
        bridge.send({'type': 'result', 'id': 'operation', 'errorKind': 'unsupported',
                     'error': '%s: %s' % (type(error).__name__, error)})
    except BaseException as error:  # noqa: BLE001 - every failure must reach the host
        bridge.send({'type': 'result', 'id': 'operation', 'errorKind': 'runtime',
                     'error': '%s: %s' % (type(error).__name__, error)})
    else:
        bridge.send({'type': 'result', 'id': 'operation', 'value': value})
    _flush_guest_output()
    _exit(0)


if __name__ == '__main__':
    try:
        main()
    except SystemExit:
        raise
    except BaseException as error:  # noqa: BLE001 - startup failures go to stderr
        sys.stderr.write('helper startup failed: %s: %s\n' % (type(error).__name__, error))
        sys.stderr.flush()
        _exit(70)
