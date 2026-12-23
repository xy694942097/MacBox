"""Exceptions shared by the helper's host-API shims."""


class UnsupportedFeature(NotImplementedError):
    """A Spider protocol feature MacBox deliberately does not provide.

    The helper reports this as ``errorKind: unsupported`` so the host can tell
    the user which part of the protocol a source needs instead of failing as a
    generic runtime error.
    """
