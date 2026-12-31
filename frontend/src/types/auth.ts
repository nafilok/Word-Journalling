export interface UserProfile {
  id: string;
  username: string;
  email: string;
  created_at?: string;
}

export type UserResponse = UserProfile;

export interface TokenResponse {
  access_token: string;
  token_type: string;
}

export interface UpdateUsernamePayload {
  username: string;
}

export interface ChangePasswordPayload {
  current_password: string;
  new_password: string;
}

export interface MessageResponse {
  message: string;
}
