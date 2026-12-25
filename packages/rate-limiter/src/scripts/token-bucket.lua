-- Atomic distributed token bucket using integer scaled micro-tokens and Redis server TIME.
-- KEYS[1]: stable bucket hash key
-- ARGV[1]: capacity (scaled integer, e.g. capacity * 1000)
-- ARGV[2]: refillRate (scaled integer per refillIntervalMs)
-- ARGV[3]: refillIntervalMs (integer milliseconds)
-- ARGV[4]: requestCost (scaled integer)
-- ARGV[5]: ttlMs (integer milliseconds)
--
-- Returns: { allowed (0|1), remainingScaled, retryAfterMs, resetAfterMs }

local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_rate = tonumber(ARGV[2])
local refill_interval_ms = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local ttl_ms = tonumber(ARGV[5])

-- Use authoritative Redis server time (seconds, microseconds)
local time_parts = redis.call('TIME')
local now_ms = (tonumber(time_parts[1]) * 1000) + math.floor(tonumber(time_parts[2]) / 1000)

local state = redis.call('HMGET', key, 'tokens', 'last_refill_ms')
local current_tokens = tonumber(state[1])
local last_refill_ms = tonumber(state[2])

if current_tokens == nil or last_refill_ms == nil then
  current_tokens = capacity
  last_refill_ms = now_ms
else
  -- Conservative handling for backward clock movement: treat negative delta as 0 elapsed
  local elapsed_ms = now_ms - last_refill_ms
  if elapsed_ms < 0 then
    elapsed_ms = 0
  end

  if elapsed_ms > 0 then
    local added = math.floor((elapsed_ms * refill_rate) / refill_interval_ms)
    if added > 0 then
      current_tokens = math.min(capacity, current_tokens + added)
      -- Advance last_refill_ms only by consumed refill time to avoid losing fractional remainder
      local consumed_ms = math.floor((added * refill_interval_ms) / refill_rate)
      last_refill_ms = last_refill_ms + consumed_ms
      if current_tokens >= capacity then
        last_refill_ms = now_ms
      end
    end
  end
end

-- Clamp defensively in case policy capacity was lowered during rollout
if current_tokens > capacity then
  current_tokens = capacity
end

local allowed = 0
local retry_after_ms = 0

if current_tokens >= cost then
  allowed = 1
  current_tokens = current_tokens - cost
else
  allowed = 0
  local deficit = cost - current_tokens
  retry_after_ms = math.ceil((deficit * refill_interval_ms) / refill_rate)
end

local remaining_to_full = capacity - current_tokens
local reset_after_ms = 0
if remaining_to_full > 0 then
  reset_after_ms = math.ceil((remaining_to_full * refill_interval_ms) / refill_rate)
end

redis.call('HSET', key, 'tokens', current_tokens, 'last_refill_ms', last_refill_ms)
redis.call('PEXPIRE', key, ttl_ms)

return { allowed, current_tokens, retry_after_ms, reset_after_ms }
