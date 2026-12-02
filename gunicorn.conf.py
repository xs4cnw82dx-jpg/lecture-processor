"""Gunicorn settings shared by both web services, read from the folder Gunicorn starts in.

Worker, thread, timeout and bind options stay on each service's start command.
"""

# Gunicorn 25 opens its control socket in a thread just before it forks the first
# worker. When that thread is writing its log line at that moment, the worker inherits
# a locked stderr, waits forever and the deploy never opens its port. Nothing here uses
# the control socket.
control_socket_disable = True
