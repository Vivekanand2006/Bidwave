-- Run once on an EXISTING database so the README demo logins work:
--   psql -U postgres -d bidwave -f fix_demo_users.sql
UPDATE users SET password = '$2a$10$lHq4oOaW/kDNYGUQMQjasu7KzfcQ7EQwy4iWyLKwnjWd68aq8o/4W', failed_attempts = 0, locked_until = NULL WHERE email = 'admin@bidwave.com';
UPDATE users SET password = '$2a$10$KHmUz5jKh0TYzgVu62gIseSZwX355RJTFo/Gi30Gs24ycEJIJSDmO',  failed_attempts = 0, locked_until = NULL WHERE email IN ('seller@demo.com','bidder@demo.com');
