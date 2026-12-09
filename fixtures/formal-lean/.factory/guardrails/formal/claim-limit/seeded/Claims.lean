/-- Seeded violation: the step forgets to check the limit. -/
def nextCount (claimed limit : Nat) : Nat :=
  claimed + 1

theorem nextCount_within_limit (claimed limit : Nat) (h : claimed ≤ limit) :
    nextCount claimed limit ≤ limit := by
  unfold nextCount
  split <;> omega
