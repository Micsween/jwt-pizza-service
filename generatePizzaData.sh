# Check if host is provided as a command line argument
if [ -z "$1" ]; then
  echo "Usage: ADMIN_EMAIL=<email> ADMIN_PASSWORD=<password> DINER_PASSWORD=<password> FRANCHISEE_PASSWORD=<password> $0 <host>"
  echo "Example host: http://localhost:3000"
  exit 1
fi
host=$1

# The admin login is whatever defaultAdmin is set to in the service's config.js
if [ -z "$ADMIN_EMAIL" ] || [ -z "$ADMIN_PASSWORD" ]; then
  echo "Set ADMIN_EMAIL and ADMIN_PASSWORD to the service's admin login"
  exit 1
fi

# The passwords to give the diner and franchisee accounts this script creates
if [ -z "$DINER_PASSWORD" ] || [ -z "$FRANCHISEE_PASSWORD" ]; then
  echo "Set DINER_PASSWORD and FRANCHISEE_PASSWORD for the accounts to create"
  exit 1
fi
# so jq can read them below
export ADMIN_EMAIL ADMIN_PASSWORD DINER_PASSWORD FRANCHISEE_PASSWORD

# jq builds the JSON so any password is escaped, and curl reads it from stdin
# so the password doesn't show up in the process list
response=$(jq -n '{email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD}' | curl -s -X PUT $host/api/auth -d @- -H 'Content-Type: application/json')
token=$(echo "$response" | jq -r '.token // empty')
if [ -z "$token" ]; then
  echo "Admin login failed"
  exit 1
fi

# Add users
jq -n '{name: "pizza diner", email: "d@jwt.com", password: env.DINER_PASSWORD}' | curl -X POST $host/api/auth -d @- -H 'Content-Type: application/json'
jq -n '{name: "pizza franchisee", email: "f@jwt.com", password: env.FRANCHISEE_PASSWORD}' | curl -X POST $host/api/auth -d @- -H 'Content-Type: application/json'

# Add menu
curl -X PUT $host/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Veggie", "description": "A garden of delight", "image":"pizza1.png", "price": 0.0038 }'  -H "Authorization: Bearer $token"
curl -X PUT $host/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Pepperoni", "description": "Spicy treat", "image":"pizza2.png", "price": 0.0042 }'  -H "Authorization: Bearer $token"
curl -X PUT $host/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Margarita", "description": "Essential classic", "image":"pizza3.png", "price": 0.0042 }'  -H "Authorization: Bearer $token"
curl -X PUT $host/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Crusty", "description": "A dry mouthed favorite", "image":"pizza4.png", "price": 0.0028 }'  -H "Authorization: Bearer $token"
curl -X PUT $host/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Charred Leopard", "description": "For those with a darker side", "image":"pizza5.png", "price": 0.0099 }'  -H "Authorization: Bearer $token"

# Add franchise and store
curl -X POST $host/api/franchise -H 'Content-Type: application/json' -d '{"name": "pizzaPocket", "admins": [{"email": "f@jwt.com"}]}'  -H "Authorization: Bearer $token"
curl -X POST $host/api/franchise/1/store -H 'Content-Type: application/json' -d '{"franchiseId": 1, "name":"SLC"}'  -H "Authorization: Bearer $token"

echo "Database data generated"