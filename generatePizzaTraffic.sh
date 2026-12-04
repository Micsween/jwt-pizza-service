#!/bin/bash

# Check if host is provided as a command line argument
if [ -z "$1" ]; then
  echo "Usage: DINER_PASSWORD=<password> FRANCHISEE_PASSWORD=<password> $0 <host>"
  echo "Example host: http://localhost:3000"
  exit 1
fi
host=$1
# The franchise and store the diners order from (1 and 1 on a freshly seeded database)
FRANCHISE_ID=${FRANCHISE_ID:-1}
STORE_ID=${STORE_ID:-1}

# The same passwords generatePizzaData.sh was given
if [ -z "$DINER_PASSWORD" ] || [ -z "$FRANCHISEE_PASSWORD" ]; then
  echo "Set DINER_PASSWORD and FRANCHISEE_PASSWORD to the accounts' passwords"
  exit 1
fi

# Trap SIGINT (Ctrl+C) to execute the cleanup function
cleanup() {
  echo "Terminating background processes..."
  kill $pid1 $pid2 $pid3 $pid4 $pid5
  exit 0
}
trap cleanup SIGINT

# Wrap curl command to return HTTP response codes
execute_curl() {
  echo $(eval "curl -s -o /dev/null -w \"%{http_code}\" $1")
}

# Function to login and get a token
# jq escapes the password, and curl reads it from stdin so it isn't in the process list
login() {
  response=$(LOGIN_EMAIL="$1" LOGIN_PASSWORD="$2" jq -n '{email: env.LOGIN_EMAIL, password: env.LOGIN_PASSWORD}' | curl -s -X PUT $host/api/auth -d @- -H 'Content-Type: application/json')
  token=$(echo "$response" | jq -r '.token // empty')
  echo $token
}

# Simulate a user requesting the menu every 3 seconds
while true; do
  result=$(execute_curl $host/api/order/menu)
  echo "Requesting menu..." $result
  sleep 3
done &
pid1=$!

# Simulate a user with an invalid email and password every 25 seconds
while true; do
  result=$(execute_curl "-X PUT \"$host/api/auth\" -d '{\"email\":\"unknown@jwt.com\", \"password\":\"bad\"}' -H 'Content-Type: application/json'")
  echo "Logging in with invalid credentials..." $result
  sleep 25
done &
pid2=$!

# Simulate a franchisee logging in every two minutes
while true; do
  token=$(login "f@jwt.com" "$FRANCHISEE_PASSWORD")
  echo "Login franchisee..." $( [ -z "$token" ] && echo "false" || echo "true" )
  sleep 110
  result=$(execute_curl "-X DELETE $host/api/auth -H \"Authorization: Bearer $token\"")
  echo "Logging out franchisee..." $result
  sleep 10
done &
pid3=$!

# Simulate a diner ordering a pizza every 50 seconds
while true; do
  token=$(login "d@jwt.com" "$DINER_PASSWORD")
  echo "Login diner..." $( [ -z "$token" ] && echo "false" || echo "true" )
  result=$(execute_curl "-X POST $host/api/order -H 'Content-Type: application/json' -d '{\"franchiseId\": $FRANCHISE_ID, \"storeId\": $STORE_ID, \"items\":[{ \"menuId\": 1 }]}'  -H \"Authorization: Bearer $token\"")
  echo "Bought a pizza..." $result
  sleep 20
  result=$(execute_curl "-X DELETE $host/api/auth -H \"Authorization: Bearer $token\"")
  echo "Logging out diner..." $result
  sleep 30
done &
pid4=$!

# Simulate a failed pizza order every 5 minutes
while true; do
  token=$(login "d@jwt.com" "$DINER_PASSWORD")
  echo "Login hungry diner..." $( [ -z "$token" ] && echo "false" || echo "true" )

  items='{ "menuId": 1 }'
  for (( i=0; i < 21; i++ ))
  do items+=', { "menuId": 1 }'
  done
  
  result=$(execute_curl "-X POST $host/api/order -H 'Content-Type: application/json' -d '{\"franchiseId\": $FRANCHISE_ID, \"storeId\": $STORE_ID, \"items\":[$items]}'  -H \"Authorization: Bearer $token\"")
  echo "Bought too many pizzas..." $result  
  sleep 5
  result=$(execute_curl "-X DELETE $host/api/auth -H \"Authorization: Bearer $token\"")
  echo "Logging out hungry diner..." $result
  sleep 295
done &
pid5=$!


# Wait for the background processes to complete
wait $pid1 $pid2 $pid3 $pid4 $pid5