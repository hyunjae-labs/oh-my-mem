"""SessionEnd hook: start the background worker and the index of conversations, then return."""
import sys

import _omm_launch

if __name__ == "__main__":
    _omm_launch.launch_from_hook("SessionEnd")
    sys.exit(0)
