---------------------------- MODULE ClaimLimit ----------------------------
EXTENDS Integers

CONSTANTS Limit, People
VARIABLES claimed, seen, done

Init == /\ claimed = 0
        /\ seen = [p \in People |-> -1]
        /\ done = [p \in People |-> FALSE]

\* Seeded violation: a sign-up looks at the count first and claims later. Four people can all look at 0.
Check(p) == /\ seen[p] = -1
            /\ seen' = [seen EXCEPT ![p] = claimed]
            /\ UNCHANGED <<claimed, done>>

Claim(p) == /\ seen[p] \in 0..(Limit - 1)
            /\ ~done[p]
            /\ claimed' = claimed + 1
            /\ done' = [done EXCEPT ![p] = TRUE]
            /\ UNCHANGED seen

Next == \E p \in People : Check(p) \/ Claim(p)

Spec == Init /\ [][Next]_<<claimed, seen, done>>

NeverOverLimit == claimed <= Limit
=============================================================================
