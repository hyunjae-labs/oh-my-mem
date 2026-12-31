"""Text that leaves this computer for another service than Claude, without what looks secret or personal.
It takes out too much rather than too little: the model that gets it only has to see what kind of work goes on.
"""
import re

import _omm_records as records

GONE = "[removed]"
_NAME = r"[\w-]{0,40}(?:pass(?:word|wd|phrase|code)?|pwd|secret|token|credential|api[_-]?key|(?:access|private|client|auth)[_-]?key)s?[\w-]{0,40}"
_QUOTED = r"\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'"
SECRETS = (
    (r"-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z)", GONE),
    (r"\beyJ[\w-]{8,}(?:\.[\w-]+)*", GONE),
    (r"://[^\s/@]+@", "://" + GONE + "@"),
    (r"(?i)(\b(?:proxy-)?authorization[\"']?\s*[:=]\s*[\"']?|\b(?:set-)?cookie:\s*)[^\"'\n]+", r"\1" + GONE),
    (r"(?i)\b(bearer|basic)\s+[\w.~+/=-]{8,}", r"\1 " + GONE),
    # curl -u name:password, curl -b name=value
    (r"(\s(?:-u|--user)[ =]?)(?:(?=[\"'][^\s:]*:)(?:%s)|[^\s\"':]+:\S+)" % _QUOTED, r"\1" + GONE),
    (r"(\s(?:-b|--cookie)[ =]?)[\"']?[\w.-]+=[^\"'\n]+[\"']?", r"\1" + GONE),
    # programs that take a password as -p, -P or -a
    (r"(\b(?:mysql\w*|mariadb\w*|sshpass|redis-cli|unzip|zip|7z|docker login|podman login|mongo\w*)\b[^\n|;&]*?\s-[pPa]\s*)(?:%s|\S+)" % _QUOTED, r"\1" + GONE),
    # name=value, name: value, "name": "value", --name value
    (r"(?i)(\b%s[\"'`]?\s*[:=]\s*|--%s\s+)(?:%s|[^\s\"',;]+)" % (_NAME, _NAME, _QUOTED), r"\1" + GONE),
    (r"(?i)([?&][\w-]*(?:key|sig|signature|token|secret|code|auth)[\w-]*=)[^&\s\"']+", r"\1" + GONE),
    (r"\bA[KS]IA[0-9A-Z]{12,}\b", GONE),
)
# After the rest: these would cut a key into pieces that nothing recognizes any more
PERSONAL = (
    (r"\b(?=\w*\d)(?=\w*[A-Za-z])\w{24,}\b", GONE),  # keys and digests without a name
    (r"(?<![\w.+-])(?!git@)[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b", GONE),
    (r"(?<!\d)(?!\d{4}-\d\d-\d\d(?!\d))(?:\d[ .-]?){7,}", GONE + " "),  # phones, cards, accounts; not a date
    (r"\b[A-Z]{1,2}\d{6,}\b", GONE),
)


def clean(text):
    import _omm_worker as worker  # large
    for pattern, put in SECRETS + ((records.SECRET, GONE), (worker.FACT_SECRET, GONE)) + PERSONAL:
        text = re.sub(pattern, put, text)
    return text
