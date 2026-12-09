---------------------------- MODULE ClaimLimit ----------------------------
EXTENDS Naturals

CONSTANTS Limit, People
VARIABLES claimed, done

Init == claimed = 0 /\ done = [p \in People |-> FALSE]

\* A sign-up checks the count and claims in one step, so two sign-ups cannot both see room for the last one.
Claim(p) == /\ ~done[p]
            /\ claimed < Limit
            /\ claimed' = claimed + 1
            /\ done' = [done EXCEPT ![p] = TRUE]

Next == \E p \in People : Claim(p)

Spec == Init /\ [][Next]_<<claimed, done>>

NeverOverLimit == claimed <= Limit
=============================================================================
