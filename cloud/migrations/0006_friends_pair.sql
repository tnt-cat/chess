-- One row per pair whoever asked first: two people asking each other at the same moment cannot make two requests.
CREATE UNIQUE INDEX friends_pair ON friends(min(a, b), max(a, b));
