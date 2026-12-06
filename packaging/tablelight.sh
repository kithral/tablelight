#!/bin/sh
# Tablelight launcher. X11 (XWayland) by default so the player window can be placed on the second display
# automatically; run `tablelight --ozone-platform=wayland` for native Wayland (later flags win).
exec electron44 /usr/lib/tablelight --ozone-platform=x11 "$@"
