@domain:primes @seam:node
Feature: Checking numbers, finding the next prime and keeping a history

  The capabilities run in a Node session over the compiled crate, through the same catalog every adapter serves.

  Background:
    Given a session over the compiled crate

  @scenario:prime
  Scenario: A prime is its own smallest factor
    When the session checks 97
    Then the answer is prime
    And its smallest factor is 97

  @scenario:composite
  Scenario: A composite answers its smallest factor
    When the session checks 91
    Then the answer is composite
    And its smallest factor is 7

  @scenario:next-prime
  Scenario: The next prime is the smallest prime above a number
    When the session asks for the next prime after 97
    Then the next prime is 101

  @scenario:check-out-of-range
  Scenario: A number below two is out of range
    When the session checks 1
    Then the call is refused as out of range from 2 to 9007199254740991

  @scenario:history-records-answered-checks
  Scenario: History records answered checks newest first and ignores out-of-range calls
    When the session checks 91
    And the session checks 1
    And the session checks 97
    Then the history numbers are "97, 91"

  @scenario:history-clear
  Scenario: Clearing the history removes every entry and reports the count
    When the session checks 91
    And the session checks 97
    And the session clears the history
    Then 2 history entries were cleared
    And the history is empty

  @scenario:history-limit
  Scenario: History keeps only the 20 newest checks
    When the session checks 21 numbers starting at 2
    Then the history has 20 entries starting with 22 and ending with 3
