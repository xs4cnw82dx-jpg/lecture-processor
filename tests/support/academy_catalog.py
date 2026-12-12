"""Read an Academy catalogue script (/academy/messages/<language>/<section>.js) the way a browser would."""
import json
import re

_GLOBAL = re.compile(r'window\.(\w+)=')


def catalog_globals(script):
    """Every global the script sets, by name: XpedMessages, and in the editor also XpedMessagesIn."""
    found, decoder = {}, json.JSONDecoder()
    for match in _GLOBAL.finditer(script):
        found[match[1]], _ = decoder.raw_decode(script, match.end())
    return found


def catalog_messages(script):
    """The messages of the page's own language."""
    return json.JSONDecoder().raw_decode(script, len('window.XpedMessages='))[0]
